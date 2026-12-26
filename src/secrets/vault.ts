import { secretStore } from './store';

/*
 * One kind of secret is one store item holding a JSON object (ADR 1002). Reads
 * are cached for a few seconds: the AI runtime asks on every call, and a
 * Keychain read is a process spawn. A write in this process drops the cache at
 * once; the other process (web or worker) sees it when its cache expires.
 */

export const SECRET_ACCOUNTS = {
  aiKeys: 'ai-keys',
  sourceKeys: 'source-keys',
  notifyTargets: 'notify-targets',
  mailboxCredentials: 'mailbox-credentials',
  /** Desktop OAuth client secret; held separately from the Gmail refresh token. */
  gmailOAuthClient: 'gmail-oauth-client',
  /** SpeakApp MCP OAuth registration, tokens and PKCE state. */
  speakAppCredentials: 'speakapp-credentials',
  /** Compensation & market data credentials (Apify API token). */
  compCredentials: 'comp-credentials',
  /** Levels.fyi REST API key (ADR 1053). */
  levelsFyiKey: 'levels-fyi-key',
  /** High-entropy telemetry deletion capability tokens (ADR 1075). */
  telemetryDeletionTokens: 'telemetry-deletion-tokens',
} as const;

export type SecretAccount = (typeof SECRET_ACCOUNTS)[keyof typeof SECRET_ACCOUNTS];

const CACHE_MS = 15_000;
const cache = new Map<SecretAccount, { at: number; value: unknown }>();
// Writes in one process run one at a time, so two tabs saving two engines
// cannot lose one of them to an interleaved read-modify-write (issue #72).
let queue: Promise<unknown> = Promise.resolve();

/** The stored JSON, or null when nothing is stored or it is not JSON. */
export async function readSecretJson(account: SecretAccount, now = Date.now()): Promise<unknown> {
  const hit = cache.get(account);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const raw = await secretStore().get(account);
  let value: unknown = null;
  if (raw !== undefined) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  cache.set(account, { at: now, value });
  return value;
}

/** Applies `change` to the stored object and writes it back; an empty object removes the item. */
export function updateSecretJson(
  account: SecretAccount,
  change: (current: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  const run = queue.then(async () => {
    cache.delete(account);
    const stored = await readSecretJson(account);
    const current = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, unknown>) } : {};
    const next = change(current);
    await secretStore().set(account, Object.keys(next).length > 0 ? JSON.stringify(next) : undefined);
    cache.delete(account);
  });
  queue = run.catch(() => undefined);
  return run;
}

export function forgetSecretCache(): void {
  cache.clear();
}
