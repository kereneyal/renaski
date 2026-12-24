import { execFile } from 'node:child_process';
import { readSecretJson, SECRET_ACCOUNTS } from './secrets/vault';
import { cliFailure, cliProbeEnv, DEFAULT_LOCAL_CONTEXT_TOKENS } from './ai-provider-parse';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { config, setInEnv } from './config';
import { desktopMode } from './local/desktop-mode';
import { currentLocale, type Locale } from './i18n/locale';
import { t } from './i18n/t';
import { logger } from './logger';
import { prisma } from './db';
import { getAiProviderById } from './ai-provider';
import { runChain } from './ai-failover';
import { cliCommand } from './cli-command';
import { SETTINGS_ID } from './settings';
import { aiKeySource, parseAiKeys, resolveAiKey, type AiKeys, type AiKeySource } from './ai-keys';
import { createCooldownTracker } from './ai-cooldown';
import { billedThisMonth, markUnparsed, recordAiCall } from './ai-ledger';
import { adaptivePolicy, decideChain, readAdaptiveSettings } from './adaptive-ai/activation';
import type { CostPolicy } from './adaptive-ai/policy';
import { currentPack } from './ai-subject';
import { knownModels, listOllamaModels, listServerModels, LOCAL_LIST_TIMEOUT_MS, preferredModel } from './server-models';
import { billingOf, isLocalUrl, type AiFeature, type BillingFacts } from './ai-usage';
import type { AiTask } from './ai-tasks';
import {
  aiEngineOrder,
  aiProviderSeed,
  cliProbeAllowed,
  parseAiEngineConfig,
  resolveAiEngine,
  type AiEngineEnv,
  type AiProviderId,
  type AiRole,
  type ResolvedAiEngine,
} from './ai-engine';

const execFileAsync = promisify(execFile);

const cooldowns = createCooldownTracker();

/** The person says an engine is fixed: this process asks it again on the next call instead of waiting out its cooldown. */
export function forgetEngineCooldown(id: AiProviderId): void {
  cooldowns.success(id);
}

/**
 * The host side of the engine merge — computed per call: CLI auth can appear
 * while the process runs (login / mounted creds), and the resolver should
 * see it immediately. `keys` are the credentials pasted in the dashboard
 * (ADR 0027); they win over the matching .env variable, so the usability
 * rules in ai-engine.ts stay the single place that decides.
 */
export function getAiEngineEnv(keys: AiKeys = {}, openAiBaseUrl: string | null = null): AiEngineEnv {
  const openAi = openAiBase(openAiBaseUrl);
  const openAiLocal = isLocalUrl(openAi);
  const hasAnthropicKey = Boolean(resolveAiKey('anthropic_api', keys));
  return {
    // The schema's default for AI_PROVIDER is not a choice anyone made: only a value set in the environment seeds the list (ADR 1064, B8).
    provider: aiProviderSeed(setInEnv('AI_PROVIDER') ? config.AI_PROVIDER : null, hasAnthropicKey),
    hasAnthropicKey,
    hasOpenAiKey: Boolean(resolveAiKey('openai_api', keys)),
    openAiLocal,
    openAiServerModel: openAiLocal ? preferredModel(knownModels(openAi)) : null,
    geminiUsable: Boolean(keys.gemini_cli) || geminiAuthConfigured(),
    codexUsable: codexAuthConfigured(),
    classifierModel: config.CLAUDE_MODEL,
    resumeModel: config.CLAUDE_MODEL_RESUME,
    coverModel: config.CLAUDE_MODEL_COVER,
    openAiModel: config.OPENAI_MODEL,
    localModel: config.LOCAL_MODEL,
  };
}

export interface AiCallRequest {
  system: string;
  user: string;
  maxTokens: number;
  /** What the call is for — its log tag and its ledger feature, a closed set (ai-usage.ts, ADR 0055). */
  label: AiFeature;
  /**
   * The posting and the resume the call serves, where the caller knows — so a
   * page can say what they cost. `packId` is filled in here from the pack
   * being prepared (ai-subject.ts), never by a caller.
   */
  subject?: { jobId?: number; resumeId?: number; packId?: number };
  /** Picks the per-engine model slot (classifier vs resume calls). */
  role: AiRole;
  timeoutMs?: number;
  /** Passed to the provider: no extended thinking (`AiRequest.thinking`). */
  thinking?: 'off';
  webTools?: boolean;
  /** The caller parses the reply as JSON; the local engine holds the model to it (ADR 0057). */
  json?: boolean;
  /** This engine alone answers, whatever the chain says, and nothing stands in for it: the engine trial (#412). */
  engine?: AiProviderId;
  /**
   * Strict single-attempt mode (controlled paid tests): exactly one request to one named engine — `engine` is
   * required, there is no failover, no provider retry, and a call that asks for web tools is refused.
   */
  singleAttempt?: boolean;
  /** Opt-in diagnostic (`AiRequest.onPartialReply`): single-attempt mode only. */
  onPartialReply?: (partial: string, outputTokens: number) => void;
  /** Use only usable engines explicitly enabled for this task; no last-resort or task fallback. */
  approvedOnly?: boolean;
  /** The last engine's one-line reason when no engine answers (#97) — same contract as AiRequest.onError. */
  onError?: (reason: string) => void;
  /** Told after every attempt the chain makes, in order: which engine ran and how it ended. No text. */
  onAttempt?: (attempt: { engine: AiProviderId; outcome: string }) => void;
}

export interface AiCallResult {
  text: string;
  providerId: AiProviderId;
  /** Model actually used; '' means the CLI's own default. */
  model: string;
  /** True when an engine other than the first one this call would ask served it. */
  viaFallback: boolean;
  /** The ledger rows the call wrote, oldest first: the failed attempts, then the answer's. Missing a row the ledger could not write. */
  ledgerIds: number[];
}

export interface AiRuntime {
  /** The usable engines that take a task, in priority order — the first one serves the call (ADR 0060). */
  chainFor(task: AiTask): AiProviderId[];
  modelFor(id: AiProviderId, role: AiRole): string;
  /** Runs the chain: first engine that answers wins; null when all fail. */
  complete(req: AiCallRequest): Promise<AiCallResult | null>;
  /** The caller could not read this reply: its ledger row says `unparsed`, not `ok` (#463). Never throws. */
  unparsed(result: AiCallResult): Promise<void>;
}

/**
 * Effective AI engine chain for one call: the AppSettings config merged with
 * the .env defaults. Read per call so a dashboard change applies on the next
 * cron tick (CLAUDE.md gotcha 9) without restarting either process.
 */
export async function getAiRuntime(): Promise<AiRuntime> {
  let raw: unknown = null;
  let keys: AiKeys = {};
  let servers: EngineServers = NO_SERVERS;
  let adaptive = readAdaptiveSettings(null);
  let budgetCents: number | null = null;
  try {
    const row = await prisma.appSettings.findUnique({
      where: { id: SETTINGS_ID },
      select: { aiEngine: true, openAiBaseUrl: true, localAiUrl: true, localContextTokens: true, adaptiveAi: true, aiBudgetCents: true },
    });
    raw = row?.aiEngine ?? null;
    adaptive = readAdaptiveSettings(row?.adaptiveAi ?? null);
    budgetCents = row?.aiBudgetCents ?? null;
    if (row) servers = { openAiBaseUrl: row.openAiBaseUrl, localAiUrl: row.localAiUrl, localContextTokens: row.localContextTokens };
  } catch (err) {
    logger.warn({ err }, 'ai: settings read failed, using .env engine');
  }
  keys = await readAiKeys();
  let resolved = resolveAiEngine(raw, getAiEngineEnv(keys, servers.openAiBaseUrl));
  if (resolved.chain.includes('openai_api') && (await askLocalModels(servers.openAiBaseUrl, keys))) {
    resolved = resolveAiEngine(raw, getAiEngineEnv(keys, servers.openAiBaseUrl));
  }
  // Off (the default), no policy and no extra query: the chain runs exactly as set.
  const policy = adaptive.enabled
    ? adaptivePolicy(adaptive, { budgetCents, billedThisMonthMicroUsd: await billedThisMonth().catch(() => Number.POSITIVE_INFINITY), enabledEngines: resolved.order })
    : null;
  return {
    chainFor: resolved.chainFor,
    modelFor: resolved.modelFor,
    complete: (req) => completeWithFailover(resolved, keys, servers, req, policy),
    unparsed: (result) => markUnparsed(result.ledgerIds.at(-1)),
  };
}

/**
 * Whether any engine could score a posting now (ADR 1064, B8). With none, a
 * tick stores what it reads unscored, as while paused, instead of handing
 * every posting to a chain that would send nothing and count each a failure.
 */
export async function scoringEngineReady(): Promise<boolean> {
  return (await getAiRuntime()).chainFor('scoring').length > 0;
}

/**
 * A server on this machine is asked what it runs before an empty slot is read
 * (#606), as the engine's Test asks it: a call asks for the model the Test
 * would, from what the server lists now — a model pulled since is seen, in
 * the worker too. A local request, and a server that is not running refuses
 * at once. True when it answered.
 */
async function askLocalModels(stored: string | null, keys: AiKeys): Promise<boolean> {
  const base = openAiBase(stored);
  if (config.OPENAI_MODEL || !isLocalUrl(base)) return false;
  return 'models' in (await listServerModels(base, resolveAiKey('openai_api', keys), LOCAL_LIST_TIMEOUT_MS));
}

/** Where the two base-URL engines send their calls, as the AI tab set them; null = .env's. */
export interface EngineServers {
  openAiBaseUrl: string | null;
  localAiUrl: string | null;
  localContextTokens: number | null;
}

const NO_SERVERS: EngineServers = { openAiBaseUrl: null, localAiUrl: null, localContextTokens: null };

/** The local engine's Ollama root: the one set on the AI tab, else OLLAMA_URL (ADR 0057). */
export function localAiBase(stored: string | null): string {
  return stored ?? config.OLLAMA_URL;
}

/** The OpenAI-compatible engine's server: the one set on the AI tab, else OPENAI_BASE_URL (TASKS S1). */
export function openAiBase(stored: string | null): string {
  return stored ?? config.OPENAI_BASE_URL;
}

/** The chain with this process's backends, ledger and cooldowns (ai-failover.ts). */
async function completeWithFailover(
  engine: ResolvedAiEngine,
  keys: AiKeys,
  servers: EngineServers,
  req: AiCallRequest,
  policy: CostPolicy | null = null,
): Promise<AiCallResult | null> {
  const billing = billingFacts(keys, servers.openAiBaseUrl);
  const admit = policy
    ? (chain: readonly AiProviderId[], call: AiCallRequest) => {
        const decision = decideChain(
          chain.map((id) => ({ id, billing: billingOf(id, billing), model: engine.modelFor(id, call.role) })),
          policy,
          { promptChars: call.system.length + call.user.length, maxTokens: call.maxTokens },
        );
        if (decision.refused.length > 0) logger.info({ label: call.label, mode: policy.mode, refused: decision.refused }, 'ai: adaptive policy left engines out');
        return decision.allowed;
      }
    : undefined;
  const packId = currentPack();
  return runChain(
    engine,
    packId === undefined ? req : { ...req, subject: { ...req.subject, packId } },
    {
      keyFor: (id) => resolveAiKey(id, keys),
      openAiBase: openAiBase(servers.openAiBaseUrl),
      localBase: localAiBase(servers.localAiUrl),
      localContextTokens: servers.localContextTokens ?? DEFAULT_LOCAL_CONTEXT_TOKENS,
      billingOf: (id) => billingOf(id, billing),
      admit,
    },
    { providerFor: getAiProviderById, record: recordAiCall, cooldowns, now: Date.now },
  );
}

/** What decides whose money an engine spends, from this host's settings (ai-usage.ts:billingOf). */
export function billingFacts(keys: AiKeys, openAiBaseUrl: string | null = null): BillingFacts {
  return { openAiBaseUrl: openAiBase(openAiBaseUrl), geminiKey: Boolean(resolveAiKey('gemini_cli', keys)) };
}

export interface AiProviderStatus {
  ok: boolean;
  detail: string;
}

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_TTL_MS = 60_000;

// Kept per language: the details are sentences, and a page in another language asks for its own.
let probeCache: { at: number; locale: Locale; enabled: string; statuses: Record<AiProviderId, AiProviderStatus> } | null = null;

/**
 * Which backends this host can actually run: key present for the APIs,
 * binary on PATH + detectable auth for the CLIs. Cached briefly — the
 * settings page calls it on every render. A caller that already holds the
 * stored keys passes them in rather than paying for a second read.
 */
export async function probeAiProviders(
  stored?: AiKeys,
): Promise<Record<AiProviderId, AiProviderStatus>> {
  const enabledNow = desktopMode(process.env) ? (await readEnabledEngines()).join(',') : '';
  // An engine enabled a moment ago is probed now, not in a minute.
  if (probeCache && probeCache.locale === currentLocale() && probeCache.enabled === enabledNow && Date.now() - probeCache.at < PROBE_TTL_MS) return probeCache.statuses;
  const allowed = cliProbeAllowed(desktopMode(process.env), await readEnabledEngines());
  const cli = (id: AiProviderId, bin: string): Promise<AiProviderStatus> =>
    allowed === null || allowed.has(id) ? probeCliBin(bin) : Promise.resolve({ ok: false, detail: t('engine.probe.notChecked') });
  const [claude, gemini, agy, codex, keys, servers] = await Promise.all([
    cli('claude_code', config.CLAUDE_CODE_BIN),
    cli('gemini_cli', config.GEMINI_CLI_BIN),
    cli('agy_cli', config.AGY_CLI_BIN),
    cli('codex_cli', config.CODEX_CLI_BIN),
    stored ?? readAiKeys(),
    readServers(),
  ]);
  const from = (id: AiProviderId): AiKeySource => aiKeySource(id, keys);
  const openAi = openAiBase(servers.openAiBaseUrl);
  const statuses: Record<AiProviderId, AiProviderStatus> = {
    anthropic_api:
      from('anthropic_api') === 'none'
        ? { ok: false, detail: t('engine.probe.anthropicNoKey') }
        : { ok: true, detail: t('engine.probe.apiKey', { origin: from('anthropic_api') }) },
    claude_code: withClaudeAuth(claude, from('claude_code')),
    gemini_cli: withGeminiAuth(gemini, from('gemini_cli')),
    agy_cli: agy,
    openai_api: isLocalUrl(openAi)
      ? await localServerStatus(openAi, resolveAiKey('openai_api', keys))
      : from('openai_api') === 'none'
        ? { ok: false, detail: t('engine.probe.openaiNoKey', { host: baseUrlHost(openAi) }) }
        : { ok: true, detail: t('engine.probe.apiKeyHost', { origin: from('openai_api'), host: baseUrlHost(openAi) }) },
    codex_cli: withCodexAuth(codex),
    local_api: await ollamaStatus(localAiBase(servers.localAiUrl)),
  };
  probeCache = { at: Date.now(), locale: currentLocale(), enabled: enabledNow, statuses };
  return statuses;
}

/** Invalidates the probe cache so a just-saved key shows up immediately. */
export function forgetAiProbe(): void {
  probeCache = null;
}

async function readAiKeys(): Promise<AiKeys> {
  try {
    return parseAiKeys(await readSecretJson(SECRET_ACCOUNTS.aiKeys));
  } catch (err) {
    logger.warn({ err }, 'ai: key read failed, using .env keys only');
    return {};
  }
}

/**
 * A server on this machine is asked what it runs (TASKS S3): a refused
 * connection answers at once, and the answer fills the model suggestions.
 * A server on the internet is not — that would be a request the user pays for.
 */
async function localServerStatus(base: string, apiKey: string | undefined): Promise<AiProviderStatus> {
  const host = baseUrlHost(base);
  const listed = await listServerModels(base, apiKey, LOCAL_LIST_TIMEOUT_MS);
  if ('reason' in listed) return { ok: false, detail: t('engine.probe.localServerReason', { reason: listed.reason }) };
  if (listed.models.length === 0) return { ok: false, detail: t('engine.probe.localServerEmpty', { host }) };
  return { ok: true, detail: t('engine.probe.localServer', { host, n: listed.models.length }) };
}

/** Ollama asked what it has pulled — on this machine by construction, so it costs a local request (ADR 0057). */
async function ollamaStatus(root: string): Promise<AiProviderStatus> {
  const host = baseUrlHost(root);
  const listed = await listOllamaModels(root, LOCAL_LIST_TIMEOUT_MS);
  if ('reason' in listed) return { ok: false, detail: t('engine.probe.ollamaReason', { reason: listed.reason }) };
  if (listed.models.length === 0) return { ok: false, detail: t('engine.probe.ollamaEmpty', { host }) };
  return { ok: true, detail: t('engine.probe.ollama', { host, n: listed.models.length }) };
}

/** The engines the person has enabled, as stored (the seed engine counts while nothing is stored), for the desktop probe rule. */
async function readEnabledEngines(): Promise<AiProviderId[]> {
  try {
    const row = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { aiEngine: true } });
    return aiEngineOrder(parseAiEngineConfig(row?.aiEngine ?? null), getAiEngineEnv().provider);
  } catch {
    return [];
  }
}

async function readServers(): Promise<EngineServers> {
  try {
    const row = await prisma.appSettings.findUnique({
      where: { id: SETTINGS_ID },
      select: { openAiBaseUrl: true, localAiUrl: true, localContextTokens: true },
    });
    return row ?? NO_SERVERS;
  } catch {
    return NO_SERVERS;
  }
}

function baseUrlHost(base: string): string {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

async function probeCliBin(bin: string): Promise<AiProviderStatus> {
  try {
    const command = cliCommand(bin);
    const { stdout } = await execFileAsync(command.file, [...command.prefix, '--version'], { timeout: PROBE_TIMEOUT_MS, env: cliProbeEnv(command.env) });
    return { ok: true, detail: stdout.trim().split('\n')[0] ?? '' };
  } catch (err) {
    // "not found" was the only sentence this had, whatever happened — a
    // permission bit, a hang, a non-zero exit all sent the user down the
    // wrong path (audit 2026-09-10, AI-4).
    const notFound = (err as { code?: unknown } | null)?.code === 'ENOENT';
    return { ok: false, detail: notFound ? t('engine.probe.notOnPath', { bin }) : `${bin}: ${cliFailure(err, PROBE_TIMEOUT_MS).reason}` };
  }
}

/**
 * A fresh gemini install exits with "Please set an Auth method" in headless
 * mode, so an installed binary alone is not usable. Auth is file/env
 * detectable (unlike Claude Code's keychain), so surface it here.
 */
function withGeminiAuth(bin: AiProviderStatus, keySource: AiKeySource): AiProviderStatus {
  if (!bin.ok) return bin;
  if (keySource === 'db') return { ok: true, detail: t('engine.probe.cliKeySaved', { version: bin.detail }) };
  if (geminiAuthConfigured()) return bin;
  return {
    ok: false,
    detail: t('engine.probe.geminiNoAuth', { version: bin.detail }),
  };
}

function geminiAuthConfigured(): boolean {
  if (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENAI_USE_VERTEXAI ||
    process.env.GOOGLE_GENAI_USE_GCA
  ) {
    return true;
  }
  const dir = join(homedir(), '.gemini');
  if (existsSync(join(dir, 'oauth_creds.json'))) return true;
  try {
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
      selectedAuthType?: string;
      security?: { auth?: { selectedType?: string } };
    };
    return Boolean(s.selectedAuthType || s.security?.auth?.selectedType);
  } catch {
    return false;
  }
}

function withCodexAuth(bin: AiProviderStatus): AiProviderStatus {
  if (!bin.ok || codexAuthConfigured()) return bin;
  return {
    ok: false,
    detail: t('engine.probe.codexNoAuth', { version: bin.detail }),
  };
}

function codexAuthConfigured(): boolean {
  return existsSync(join(homedir(), '.codex', 'auth.json'));
}

/**
 * `claude --version` answers from a logged-out CLI too, so the binary alone
 * said "available" for an engine that fails on its first call. Auth is not
 * fully detectable (macOS keeps the interactive login in the Keychain), so
 * this reads the signals the CLI leaves on disk instead of spending a live
 * call on every settings render — the Test button stays the ground truth.
 */
function withClaudeAuth(bin: AiProviderStatus, keySource: AiKeySource): AiProviderStatus {
  if (!bin.ok) return bin;
  if (keySource === 'db') return { ok: true, detail: t('engine.probe.cliTokenSaved', { version: bin.detail }) };
  if (claudeAuthConfigured()) return bin;
  return {
    ok: false,
    detail: t('engine.probe.claudeNoAuth', { version: bin.detail }),
  };
}

/** Where the CLI keeps its config: CLAUDE_CONFIG_DIR wins, else ~/.claude. */
function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

// ~/.claude.json also holds per-project history, so it can grow large. Above
// this size the probe stops rather than parse megabytes once a minute.
const CLAUDE_CONFIG_MAX_BYTES = 8 * 1024 * 1024;

function claudeAuthConfigured(): boolean {
  // Only the OAuth token: ANTHROPIC_API_KEY is deliberately kept out of this
  // child's environment (ai-provider-parse.ts:CLI_PROVIDER_ENV_KEYS), so
  // counting it here would call a logged-out CLI "available" again.
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return true;
  // Linux (and Docker) write the OAuth credentials next to the config.
  if (existsSync(join(claudeConfigDir(), '.credentials.json'))) return true;
  // macOS keeps the tokens in the Keychain but records the logged-in account
  // in the config file — enough to tell "logged in" from "never logged in".
  for (const file of [join(claudeConfigDir(), '.claude.json'), join(homedir(), '.claude.json')]) {
    try {
      if (statSync(file).size > CLAUDE_CONFIG_MAX_BYTES) continue;
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { oauthAccount?: unknown };
      if (parsed.oauthAccount) return true;
    } catch {
      // Missing or unreadable: try the next candidate.
    }
  }
  return false;
}
