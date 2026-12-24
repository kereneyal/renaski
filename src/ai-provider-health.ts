import type { AiProviderId } from './ai-engine';
import type { RecentAttempt } from './ai-health';

/*
 * An engine's last known health, read off the ledger (ADR 0055) and nothing
 * else: every chain attempt and every Test already lands in `ai_call` with
 * its engine, its outcome and its time — no prompt, no reply, no key — so the
 * health of a provider needs no table of its own. What it needs beside the
 * ledger is the moment the person changed the engine's credential or address
 * (`AppSettings.aiHealthResetAt`): an observation made before that describes
 * a configuration that is gone, and is not shown.
 *
 * Configuration and health are two questions and two answers. A configured
 * engine is not an available one; an engine nobody called has no health but
 * `unknown`, and an old observation says so (`stale`).
 *
 * Pure. The links are the providers' own management pages, written here and
 * nowhere else; a URL is never taken from a provider's error text.
 */

/** What the person set up: off, set up and off, on but missing what it needs, on. */
export type EngineConfigState = 'not_configured' | 'disabled' | 'config_required' | 'enabled';

/** What the engine's last calls said. `unknown` until one is on record since the last change. */
export type EngineHealthStatus =
  | 'available'
  | 'no_credits'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'auth_failed'
  | 'unavailable'
  | 'unsupported'
  | 'unknown';

/**
 * The ledger's outcome → the health it shows. A reply the model got wrong (cut
 * off, empty, unparsed, refused) says nothing about whether the provider takes
 * calls, so it is not an observation of health: the provider answered.
 */
const HEALTH_OF: Readonly<Record<string, EngineHealthStatus>> = {
  ok: 'available',
  cut_off: 'available',
  empty: 'available',
  unparsed: 'available',
  refused: 'available',
  no_credits: 'no_credits',
  quota_exceeded: 'quota_exceeded',
  rate_limited: 'rate_limited',
  unauthorized: 'auth_failed',
  unreachable: 'unavailable',
  timeout: 'unavailable',
  error: 'unavailable',
  too_large: 'unsupported',
};

/** An observation older than this is shown as last known, not as now. */
export const HEALTH_STALE_MS = 24 * 60 * 60 * 1000;

export interface EngineHealth {
  config: EngineConfigState;
  status: EngineHealthStatus;
  /** When the status was seen; null for `unknown`. */
  observedAt: Date | null;
  lastOkAt: Date | null;
  lastFailureAt: Date | null;
  /** The status is older than HEALTH_STALE_MS, or there is none. */
  stale: boolean;
}

export interface HealthInput {
  /** The probe found what the engine needs (a binary, a key, a server). */
  configured: boolean;
  enabled: boolean;
  /** This engine's attempts, newest first (ai-ledger.ts:loadRecentAttempts). */
  attempts: readonly RecentAttempt[];
  /** Its newest answered call, which may be older than the attempts read. */
  lastOkAt: Date | null;
  /** When its credential or address last changed; observations before it are dropped. */
  resetAt: Date | null;
  now: Date;
}

export function configState(configured: boolean, enabled: boolean): EngineConfigState {
  if (enabled) return configured ? 'enabled' : 'config_required';
  return configured ? 'disabled' : 'not_configured';
}

export function engineHealth(input: HealthInput): EngineHealth {
  const after = (at: Date) => input.resetAt === null || at.getTime() > input.resetAt.getTime();
  const seen = input.attempts.filter((a) => after(a.at) && HEALTH_OF[a.outcome] !== undefined);
  const newest = seen[0];
  const failure = seen.find((a) => HEALTH_OF[a.outcome] !== 'available');
  const ok = input.lastOkAt && after(input.lastOkAt) ? input.lastOkAt : null;
  const status = newest ? HEALTH_OF[newest.outcome]! : ok ? 'available' : 'unknown';
  const observedAt = newest?.at ?? ok;
  return {
    config: configState(input.configured, input.enabled),
    status,
    observedAt,
    lastOkAt: ok,
    lastFailureAt: failure?.at ?? null,
    stale: observedAt === null || input.now.getTime() - observedAt.getTime() > HEALTH_STALE_MS,
  };
}

/** The reset moments as stored: an engine id → an ISO time. Anything else is dropped. */
export function readResetTimes(raw: unknown): Partial<Record<string, Date>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Partial<Record<string, Date>> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') continue;
    const at = new Date(value);
    if (!Number.isNaN(at.getTime())) out[id] = at;
  }
  return out;
}

/** A provider's own management pages, by what they are for. */
export type ProviderLinkKind = 'credits' | 'usage' | 'credentials';

type LinkSet = Partial<Record<ProviderLinkKind, string>>;

/*
 * Checked 2026-12-24 against each provider's own help pages. A provider whose
 * page could not be confirmed has no link, and the card says what to do in
 * words instead.
 */
const ANTHROPIC: LinkSet = {
  credits: 'https://platform.claude.com/settings/billing',
  usage: 'https://platform.claude.com/usage',
  credentials: 'https://platform.claude.com/settings/keys',
};
const OPENAI: LinkSet = {
  credits: 'https://platform.openai.com/settings/organization/billing/overview',
  usage: 'https://platform.openai.com/usage',
  credentials: 'https://platform.openai.com/api-keys',
};
const OPENROUTER: LinkSet = {
  credits: 'https://openrouter.ai/settings/credits',
  credentials: 'https://openrouter.ai/settings/keys',
};
const CLAUDE_PLAN: LinkSet = { usage: 'https://claude.ai/settings/usage' };
const CODEX_PLAN: LinkSet = { usage: 'https://help.openai.com/en/articles/11369540-codex-usage-limits' };
const GEMINI: LinkSet = {
  credits: 'https://ai.google.dev/gemini-api/docs/billing',
  usage: 'https://ai.google.dev/gemini-api/docs/rate-limits',
  credentials: 'https://aistudio.google.com/apikey',
};

/** The OpenAI-compatible engine's pages depend on the server it calls; a local or unknown one has none. */
function openAiCompatible(base: string): LinkSet {
  let host: string;
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (host === 'api.openai.com') return OPENAI;
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return OPENROUTER;
  return {};
}

/** The management pages for an engine. A model on this computer has no billing. */
function providerLinks(id: AiProviderId, openAiBase: string): LinkSet {
  switch (id) {
    case 'anthropic_api':
      return ANTHROPIC;
    case 'openai_api':
      return openAiCompatible(openAiBase);
    case 'claude_code':
      return CLAUDE_PLAN;
    case 'codex_cli':
      return CODEX_PLAN;
    case 'gemini_cli':
      return GEMINI;
    case 'agy_cli':
    case 'local_api':
      return {};
  }
}

/** Which of an engine's pages a status calls for, most useful first. */
const LINKS_FOR: Readonly<Record<EngineHealthStatus, readonly ProviderLinkKind[]>> = {
  available: [],
  unknown: [],
  no_credits: ['credits', 'usage'],
  quota_exceeded: ['usage', 'credits'],
  rate_limited: ['usage'],
  auth_failed: ['credentials'],
  unavailable: [],
  unsupported: [],
};

export interface ProviderLink {
  kind: ProviderLinkKind;
  href: string;
}

/** The links that help with this status on this engine; none when the provider has no such page. */
export function recoveryLinks(id: AiProviderId, status: EngineHealthStatus, openAiBase: string): ProviderLink[] {
  const pages = providerLinks(id, openAiBase);
  return LINKS_FOR[status].flatMap((kind) => (pages[kind] ? [{ kind, href: pages[kind]! }] : []));
}

/** A status worth telling the person about: something they may have to act on. */
export function needsAttention(status: EngineHealthStatus): boolean {
  return status !== 'available' && status !== 'unknown';
}

/** The ledger's outcome as a health status, for a run's notice; null for an answer. */
export function healthOfOutcome(outcome: string): EngineHealthStatus | null {
  const status = HEALTH_OF[outcome];
  return status && status !== 'available' ? status : null;
}
