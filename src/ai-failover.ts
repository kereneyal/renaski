import { logger } from './logger';
import { AI_PROVIDER_LABELS, preferWebTools, type AiProviderId, type ResolvedAiEngine } from './ai-engine';
import { t } from './i18n/t';
import { taskOf } from './ai-tasks';
import type { CooldownTracker } from './ai-cooldown';
import type { AiProvider } from './ai-provider';
import type { AiCallRequest, AiCallResult } from './ai-runtime';
import type { LedgerInput } from './ai-spend';
import type { AiBilling } from './ai-usage';
import { hashShortId } from './text-utils';
import { engineAttempted } from './ai-attempts';

/*
 * One logical AI call run down the engine chain (ADR 0013/0014) — the engines
 * that take the call's task (ADR 0060): the first engine that answers wins,
 * every attempt goes in the ledger (ADR 0055), a failing engine cools down
 * and a refused credential is left alone until it changes (H40). Its I/O is
 * injected — the backends, the ledger, the clock — so the loop itself is
 * tested (H45); ai-runtime.ts hands it the real ones.
 */

// Chain guards (docs/ai-engine-improvements.md item 2): at most this many
// engines per logical call, inside a deadline of FACTOR × the per-attempt
// timeout — a 3-CLI verify chain must not become a 30-minute wait.
const MAX_ENGINE_SWITCHES = 3;
const CHAIN_DEADLINE_FACTOR = 2;
const MIN_REMAINING_MS = 5_000;
// Mirrors the provider-internal CLI default timeout.
const DEFAULT_ATTEMPT_TIMEOUT_MS = 180_000;
/**
 * A model on this machine answers in minutes where a hosted one takes
 * seconds, and waits its turn behind the calls before it (ADR 0057): its
 * attempt gets this much more of the clock, and the chain's deadline grows
 * with it so the engine behind still has its own.
 */
const ENGINE_TIME_FACTOR: Partial<Record<AiProviderId, number>> = { local_api: 3 };
const timeFactor = (id: AiProviderId): number => ENGINE_TIME_FACTOR[id] ?? 1;

/**
 * Fail over only when another provider can plausibly complete the same call.
 * A refusal, truncated/empty answer, or oversized prompt is about this
 * request or reply, not provider availability; sending it to more vendors is
 * both wasteful and an unsafe fan-out of the posting/resume content.
 */
/** A user-safe summary: engine names only, never vendor text, URLs, prompts, replies, or credentials. */
function chainFailureReason(tried: readonly AiProviderId[], stoppedOnReply: boolean): string {
  if (tried.length === 0) return t('engine.fail.chainNoApproved');
  const engines = tried.map((id) => AI_PROVIDER_LABELS[id]).join(', ');
  return t(stoppedOnReply ? 'engine.fail.chainReply' : 'engine.fail.chainProviders', { engines });
}

export interface ChainContext {
  /** The credential each engine calls with (ai-keys.ts), undefined for a sign-in the CLI keeps itself. */
  keyFor(id: AiProviderId): string | undefined;
  /** Where the OpenAI-compatible engine sends its calls (ai-runtime.ts:openAiBase). */
  openAiBase: string;
  /** The local engine's Ollama root and the context window it asks for (ADR 0057). */
  localBase: string;
  localContextTokens: number;
  billingOf(id: AiProviderId): AiBilling;
  /**
   * ADR 1060 phase 2: the adaptive engine's narrowing of the chain (cost mode,
   * budget, consent), absent while it is off. It only removes engines; an
   * empty result fails the call with "no approved engine", never a fallback
   * to an engine it refused. A one-engine call (`req.engine`, the Test and
   * the trial) is the person's own click and is left alone.
   */
  admit?(chain: readonly AiProviderId[], req: AiCallRequest): AiProviderId[];
}

export interface ChainDeps {
  /** The backend for an engine; throws when it cannot be built on this host. */
  providerFor(id: AiProviderId): AiProvider;
  /** One ledger row per attempt, and its id (null = not written); never throws (ai-ledger.ts:recordAiCall). */
  record(row: LedgerInput): Promise<number | null>;
  cooldowns: CooldownTracker;
  now(): number;
}

export async function runChain(
  engine: ResolvedAiEngine,
  req: AiCallRequest,
  ctx: ChainContext,
  deps: ChainDeps,
): Promise<AiCallResult | null> {
  // A fingerprint, never the key: a refusal is lifted by a different one.
  const credential = (id: AiProviderId) => hashShortId(ctx.keyFor(id) ?? '');
  const task = taskOf(req.label);
  // Strict single-attempt mode fails closed BEFORE any request: one named engine, no web-tool resumes.
  if ((req.singleAttempt && (!req.engine || req.webTools)) || (req.onPartialReply && !req.singleAttempt)) {
    logger.error({ label: req.label, engineNamed: Boolean(req.engine), webTools: Boolean(req.webTools) }, 'ai: single-attempt call refused, nothing was sent');
    req.onError?.(t('engine.fail.singleAttemptRefused'));
    return null;
  }
  // No AI until the person enables an engine (ADR 1064, B8): nothing is spawned, called or recorded.
  if (!req.engine && engine.chain.length === 0) {
    logger.info({ label: req.label }, 'ai: no engine is enabled; nothing was sent');
    req.onError?.(t('engine.fail.noEngine'));
    return null;
  }
  const offered = req.engine
    ? [req.engine]
    : req.approvedOnly
      ? engine.chain.filter((id) => task !== null && engine.order.includes(id) && engine.takes(id, task))
      : engine.chainFor(task);
  const takers = ctx.admit && !req.engine ? ctx.admit(offered, req) : offered;
  // Verification asks for web tools — prefer engines that have them, but a
  // tool-less engine is still better than no answer at all.
  const chain = [...new Set(req.webTools ? preferWebTools(takers) : takers)];
  // Engines in cooldown are skipped — unless that would leave nothing to try.
  const hot = chain.filter((id) => deps.cooldowns.blockedUntil(id, credential(id)) === null);
  if (hot.length > 0 && hot.length < chain.length) {
    logger.debug({ cooling: chain.filter((id) => !hot.includes(id)), label: req.label }, 'ai: engines in cooldown, skipped');
  }
  const tryList = (hot.length > 0 ? hot : chain).slice(0, req.singleAttempt ? 1 : MAX_ENGINE_SWITCHES);
  const perAttemptMs = req.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const deadline = deps.now() + perAttemptMs * CHAIN_DEADLINE_FACTOR * Math.max(1, ...tryList.map(timeFactor));
  const ledgerIds: number[] = [];
  const tried: AiProviderId[] = [];
  let stoppedOnReply = false;
  for (let i = 0; i < tryList.length; i++) {
    const id = tryList[i]!;
    const remainingMs = deadline - deps.now();
    if (i > 0 && remainingMs < MIN_REMAINING_MS) {
      logger.warn({ tried: tryList.slice(0, i), label: req.label }, 'ai: chain deadline reached');
      break;
    }
    let provider: AiProvider;
    tried.push(id);
    try {
      provider = deps.providerFor(id);
    } catch (err) {
      logger.warn({ err, provider: id }, 'ai: engine not constructible, skipping');
      const started = deps.now();
      const row = await deps.record({
        at: new Date(started), durationMs: 0, engine: id, model: engine.modelFor(id, req.role),
        feature: req.label, outcome: 'error', spend: null, viaFallback: id !== chain[0],
        billing: ctx.billingOf(id), jobId: req.subject?.jobId, resumeId: req.subject?.resumeId, packId: req.subject?.packId,
      });
      if (row !== null) ledgerIds.push(row);
      continue;
    }
    const model = engine.modelFor(id, req.role);
    const started = deps.now();
    let providerReason = '';
    const attempt = await provider.complete({
      system: req.system,
      user: req.user,
      maxTokens: req.maxTokens,
      label: req.label,
      model,
      timeoutMs: Math.min(perAttemptMs * timeFactor(id), remainingMs),
      webTools: req.webTools,
      ...(req.thinking && { thinking: req.thinking }),
      ...(req.singleAttempt && { singleAttempt: true }),
      ...(req.onPartialReply && { onPartialReply: req.onPartialReply }),
      json: req.json,
      apiKey: ctx.keyFor(id),
      ...(id === 'openai_api' && { baseUrl: ctx.openAiBase }),
      ...(id === 'local_api' && { baseUrl: ctx.localBase, contextTokens: ctx.localContextTokens }),
      // A chain never exposes a provider's raw sentence. A one-engine trial
      // keeps its detailed diagnostic because that is the purpose of Test.
      onError: req.engine ? req.onError : (reason) => { providerReason = reason; },
    });
    const viaFallback = id !== chain[0];
    // Every attempt, the failed ones too: a cut-off reply was billed (ADR 0055).
    const row = await deps.record({
      at: new Date(started),
      // The engine's own time: a wait for a local server's one slot is not the model being slow (#564).
      durationMs: deps.now() - started - (attempt.queuedMs ?? 0),
      engine: id,
      model,
      feature: req.label,
      outcome: attempt.outcome,
      spend: attempt.spend,
      viaFallback,
      billing: ctx.billingOf(id),
      jobId: req.subject?.jobId,
      resumeId: req.subject?.resumeId,
      packId: req.subject?.packId,
    });
    if (row !== null) ledgerIds.push(row);
    req.onAttempt?.({ engine: id, outcome: attempt.outcome });
    engineAttempted({ engine: id, outcome: attempt.outcome });
    // The engine that failed logged why, and the ledger keeps every fallback
    // (ADR 0055): the chain's own lines are information, and nothing at all
    // while the primary rests in its cooldown — one line per call is enough (#571).
    if (attempt.text !== null) {
      deps.cooldowns.success(id);
      if (i > 0) logger.info({ served: id, primary: chain[0], label: req.label }, 'ai: served by fallback engine');
      return { text: attempt.text, providerId: id, model, viaFallback, ledgerIds };
    }
    // A refused key and an empty account clear only when the person acts: a new
    // key lifts the wait at once, a top-up within REFUSED_COOLDOWN_MS (or Test).
    if (attempt.outcome === 'unauthorized' || attempt.outcome === 'no_credits') deps.cooldowns.refused(id, credential(id));
    else deps.cooldowns.failure(id);
    if (req.singleAttempt || attempt.failover !== 'provider') {
      stoppedOnReply = true;
      logger.warn({ failed: id, outcome: attempt.outcome, label: req.label }, 'ai: reply failure is not eligible for provider failover');
      if (providerReason) logger.debug({ provider: id, reason: providerReason, label: req.label }, 'ai: provider failure detail');
      break;
    }
    if (i < tryList.length - 1) {
      logger.info({ failed: id, outcome: attempt.outcome, next: tryList[i + 1], label: req.label }, 'ai: engine failed, trying next');
    }
  }
  if (!req.engine) req.onError?.(chainFailureReason(tried, stoppedOnReply));
  logger.error({ chain: tryList, tried, label: req.label, stoppedOnReply }, 'ai: every eligible engine in the chain failed');
  return null;
}
