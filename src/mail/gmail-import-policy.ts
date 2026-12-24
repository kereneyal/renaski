import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/*
 * Gmail automatic import, Phase 2 (ADR 1027 and ADR 1041 addenda, 2026-12-21):
 * the pure rules. Consent, the sender and domain allowlist, the run window,
 * the protected cursor and the gate that decides whether a run may start.
 * No database, no network, no AI, and no job is created here.
 *
 * The feature flag is off by default. It is on only when the environment sets
 * GMAIL_AUTO_IMPORT_ENABLED=true, which is how controlled local testing turns it
 * on. It only opens the gate: a run still needs consent, an allowlist and an
 * acknowledged preview. A missing, legacy or malformed setting cannot start a run either.
 */

/** Feature flag. Off unless GMAIL_AUTO_IMPORT_ENABLED=true: automatic import cannot start, whatever the consent, allowlist or cursor says. */
export const GMAIL_AUTO_IMPORT_ENABLED = process.env.GMAIL_AUTO_IMPORT_ENABLED === 'true';

export const GMAIL_IMPORT_POLICY_VERSION = 'gmail-import-v1';
export const RELEVANCE_POLICY = 'high-confidence-only';

const HOUR_MS = 3_600_000;
const FIRST_RUN_LOOKBACK_HOURS_MAX = 168;
/** A later run starts this long before the last successful window end, so nothing falls between two runs. Deduplication makes the overlap safe. */
export const OVERLAP_MINUTES = 60;
/** A run never reads more than this window, however long the machine was off. */
export const CATCH_UP_MAX_HOURS = 168;
export const ALLOWLIST_MAX_ENTRIES = 100;
const RUN_LIMIT_MAX = { maxMessages: 50, maxCandidates: 50, maxImported: 25 } as const;
/** A run still marked RUNNING after this long belongs to a process that stopped; it is failed, not waited on. */
export const RUN_STALE_MS = 30 * 60_000;
export const RUN_RETENTION_DAYS = 30;

const RUN_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** The fixed failure words a run may record. Never a vendor message, which may carry mail text. */
const FAILURE_CATEGORIES = ['gmail-unavailable', 'authorization', 'quota', 'store', 'stale', 'cancelled', 'policy'] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

const RUN_COUNT_KEYS = ['messages', 'candidates', 'imported', 'review', 'rejected', 'duplicate', 'failed'] as const;
export type RunCounts = Record<(typeof RUN_COUNT_KEYS)[number], number>;

export const RunLimitsSchema = z.object({
  maxMessages: z.number().int().min(1).max(RUN_LIMIT_MAX.maxMessages),
  maxCandidates: z.number().int().min(1).max(RUN_LIMIT_MAX.maxCandidates),
  maxImported: z.number().int().min(1).max(RUN_LIMIT_MAX.maxImported),
}).strict();
export type RunLimits = z.infer<typeof RunLimitsSchema>;

const ALLOWLIST_SCOPES = ['sender', 'domain', 'both'] as const;
export type AllowlistScope = (typeof ALLOWLIST_SCOPES)[number];

/** The consent a person gives for automatic import. It is separate from the Gmail connection and from the daily scan. */
const ImportConsentSchema = z.object({
  mode: z.literal('auto'),
  consentedAt: z.string().datetime(),
  policyVersion: z.string().min(1).max(64),
  timezone: z.string().min(1).max(64),
  firstRunLookbackHours: z.number().int().min(1).max(FIRST_RUN_LOOKBACK_HOURS_MAX),
  relevancePolicy: z.literal(RELEVANCE_POLICY),
  limits: RunLimitsSchema,
  allowlistScope: z.enum(ALLOWLIST_SCOPES),
  /** The exact allowlist consented to, as canonical values (see allowlistDigest). Any address or domain change makes the consent stale. */
  allowlistDigest: z.string().length(64),
  /** A hash of the material fields as they were consented to. A change to any of them makes the consent stale. */
  materialFingerprint: z.string().length(64),
}).strict();
export type ImportConsent = z.infer<typeof ImportConsentSchema>;

/** The person's own allowlist. Values are typed or approved by the person; never taken from a mail. */
const AllowlistSchema = z.object({
  senders: z.array(z.string().max(254)).max(ALLOWLIST_MAX_ENTRIES),
  domains: z.array(z.string().max(253)).max(ALLOWLIST_MAX_ENTRIES),
}).strict();
export type Allowlist = z.infer<typeof AllowlistSchema>;

const GmailImportSettingsSchema = z.object({
  consent: ImportConsentSchema.nullable(),
  allowlist: AllowlistSchema,
}).strict();
export type GmailImportSettings = z.infer<typeof GmailImportSettingsSchema>;

const NO_IMPORT_SETTINGS: GmailImportSettings = { consent: null, allowlist: { senders: [], domains: [] } };

/** A missing or legacy value reads as "never consented", not as an error that could be read as a yes. */
export function parseImportSettings(raw: unknown): { settings: GmailImportSettings; malformed: boolean } {
  if (raw === null || raw === undefined) return { settings: NO_IMPORT_SETTINGS, malformed: false };
  const parsed = GmailImportSettingsSchema.safeParse(raw);
  return parsed.success ? { settings: parsed.data, malformed: false } : { settings: NO_IMPORT_SETTINGS, malformed: true };
}

// ---- allowlist -------------------------------------------------------------

const SENDER = /^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,}$/;
const DOMAIN = /^([a-z0-9-]+\.)+[a-z]{2,}$/;

/** A sender is one exact ASCII address. Wildcards, display names and internationalised forms are refused. */
export function canonicalSender(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value.length > 254 || value.includes('*')) return null;
  return SENDER.test(value) ? value : null;
}

/** A domain is one registered name such as example.com. A bare label, a wildcard, an IP address or a name with "@" is refused. */
export function canonicalDomain(raw: string): string | null {
  const value = raw.trim().toLowerCase().replace(/^@/, '');
  if (value.length > 253 || value.includes('*') || value.includes('@')) return null;
  return DOMAIN.test(value) ? value : null;
}

export interface AllowlistEdit {
  allowlist: Allowlist;
  /** How many typed values were refused. The values themselves are never returned, so an error cannot show them. */
  refused: number;
  /** True when a list is over ALLOWLIST_MAX_ENTRIES. Such a list is never stored: the stored value would not parse back. */
  tooMany: boolean;
}

/** Canonicalises and de-duplicates what the person typed. A refused value is counted, never echoed. */
export function buildAllowlist(input: { senders: readonly string[]; domains: readonly string[] }): AllowlistEdit {
  let refused = 0;
  const senders = new Set<string>();
  const domains = new Set<string>();
  for (const raw of input.senders) {
    const value = canonicalSender(raw);
    if (value) senders.add(value); else refused += 1;
  }
  for (const raw of input.domains) {
    const value = canonicalDomain(raw);
    if (value) domains.add(value); else refused += 1;
  }
  return {
    allowlist: { senders: [...senders].sort(), domains: [...domains].sort() },
    refused,
    tooMany: senders.size > ALLOWLIST_MAX_ENTRIES || domains.size > ALLOWLIST_MAX_ENTRIES,
  };
}

/** Exact match only. An approved domain covers its own addresses; an approved sender never approves its domain. */
export function senderApproved(allowlist: Allowlist, from: string): boolean {
  const address = from.trim().toLowerCase();
  if (allowlist.senders.includes(address)) return true;
  const at = address.lastIndexOf('@');
  return at > 0 && allowlist.domains.includes(address.slice(at + 1));
}

export function allowlistScope(allowlist: Allowlist): AllowlistScope | null {
  const hasSenders = allowlist.senders.length > 0;
  const hasDomains = allowlist.domains.length > 0;
  if (hasSenders && hasDomains) return 'both';
  if (hasSenders) return 'sender';
  if (hasDomains) return 'domain';
  return null;
}

/**
 * A hash of the exact allowlist, as canonical values: each address and domain trimmed and lowercased, duplicates
 * removed, sorted. The order in which they were typed, and letter case and spaces, do not change it. Adding,
 * removing or changing any address or domain does.
 */
export function allowlistDigest(allowlist: Allowlist): string {
  const senders = [...new Set(allowlist.senders.map((s) => canonicalSender(s) ?? s.trim().toLowerCase()))].sort();
  const domains = [...new Set(allowlist.domains.map((d) => canonicalDomain(d) ?? d.trim().toLowerCase().replace(/^@/, '')))].sort();
  return createHash('sha256').update(JSON.stringify([senders, domains])).digest('hex');
}

// ---- consent ----------------------------------------------------------------

export interface MaterialFields {
  policyVersion: string;
  timezone: string;
  firstRunLookbackHours: number;
  relevancePolicy: string;
  limits: RunLimits;
  allowlistScope: AllowlistScope;
  allowlistDigest: string;
}

/**
 * True when a stored cursor lies after the clock now. The window would then start after it ends, and a run
 * would move the cursor backwards. Such a run is refused until the clock is right again.
 */
export function cursorAheadOfClock(cursor: Date, now: Date): boolean {
  return cursor.getTime() > now.getTime();
}

/** A stable hash of the fields a person consented to. Any change to one of them needs a new consent. */
function materialFingerprint(fields: MaterialFields): string {
  const canonical = JSON.stringify([
    fields.policyVersion,
    fields.timezone,
    fields.firstRunLookbackHours,
    fields.relevancePolicy,
    [fields.limits.maxMessages, fields.limits.maxCandidates, fields.limits.maxImported],
    fields.allowlistScope,
    fields.allowlistDigest,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export type ConsentRefusal = 'missing' | 'stale-policy' | 'changed' | 'scope-changed' | 'no-allowlist';
export type ConsentCheck = { ok: true } | { ok: false; reason: ConsentRefusal };

/**
 * Whether the stored consent still stands. Missing, from an older policy, changed
 * since it was given, or not matching the allowlist now in place: refused.
 */
export function checkConsent(settings: GmailImportSettings, policyVersion = GMAIL_IMPORT_POLICY_VERSION): ConsentCheck {
  const consent = settings.consent;
  if (!consent) return { ok: false, reason: 'missing' };
  if (consent.policyVersion !== policyVersion) return { ok: false, reason: 'stale-policy' };
  const scope = allowlistScope(settings.allowlist);
  if (scope === null) return { ok: false, reason: 'no-allowlist' };
  if (scope !== consent.allowlistScope) return { ok: false, reason: 'scope-changed' };
  // The exact addresses and domains, not only their scope: a changed list needs a new consent.
  if (allowlistDigest(settings.allowlist) !== consent.allowlistDigest) return { ok: false, reason: 'changed' };
  const fingerprint = materialFingerprint({
    policyVersion: consent.policyVersion,
    timezone: consent.timezone,
    firstRunLookbackHours: consent.firstRunLookbackHours,
    relevancePolicy: consent.relevancePolicy,
    limits: consent.limits,
    allowlistScope: consent.allowlistScope,
    allowlistDigest: consent.allowlistDigest,
  });
  if (fingerprint !== consent.materialFingerprint) return { ok: false, reason: 'changed' };
  return { ok: true };
}

/** Builds the consent record from the values the person approved. The fingerprint is computed here, never supplied. */
export function buildConsent(input: {
  consentedAt: Date;
  timezone: string;
  firstRunLookbackHours: number;
  limits: RunLimits;
  allowlist: Allowlist;
}): ImportConsent {
  const scope = allowlistScope(input.allowlist);
  if (scope === null) throw new Error('gmail-import: consent needs a non-empty allowlist');
  if (!isValidTimezone(input.timezone)) throw new Error('gmail-import: unknown time zone');
  const fields: MaterialFields = {
    policyVersion: GMAIL_IMPORT_POLICY_VERSION,
    timezone: input.timezone,
    firstRunLookbackHours: input.firstRunLookbackHours,
    relevancePolicy: RELEVANCE_POLICY,
    limits: RunLimitsSchema.parse(input.limits),
    allowlistScope: scope,
    allowlistDigest: allowlistDigest(input.allowlist),
  };
  return ImportConsentSchema.parse({
    mode: 'auto',
    consentedAt: input.consentedAt.toISOString(),
    ...fields,
    materialFingerprint: materialFingerprint(fields),
  });
}

// ---- gate -------------------------------------------------------------------

export type GateRefusal = 'flag-off' | 'not-connected' | 'no-query' | ConsentRefusal;
export type ImportGate = { run: true } | { run: false; reason: GateRefusal };

/**
 * The single decision for starting a run. The flag is checked first, so no
 * other state can open it. Everything else in the list must also hold.
 */
export function importGate(input: {
  flag: boolean;
  settings: GmailImportSettings;
  connected: boolean;
  query: string;
  policyVersion?: string;
}): ImportGate {
  if (input.flag !== true) return { run: false, reason: 'flag-off' };
  if (!input.connected) return { run: false, reason: 'not-connected' };
  if (input.query.trim().length === 0) return { run: false, reason: 'no-query' };
  const consent = checkConsent(input.settings, input.policyVersion);
  if (!consent.ok) return { run: false, reason: consent.reason };
  return { run: true };
}

/** Why a scheduled run must not even read the credential: the consent or the allowlist is missing. Pure. */
export type ScheduledSkip = 'no-consent' | 'no-allowlist';

/**
 * The scheduler's check, before any credential, token or Gmail access. Consent that is missing, or that no
 * longer matches the current policy and allowlist, is 'no-consent'. A consent with an empty allowlist is 'no-allowlist'.
 */
export function scheduledSkipReason(settings: GmailImportSettings): ScheduledSkip | null {
  if (!settings.consent) return 'no-consent';
  if (settings.allowlist.senders.length === 0 && settings.allowlist.domains.length === 0) return 'no-allowlist';
  if (!checkConsent(settings).ok) return 'no-consent';
  return null;
}

// ---- window and cursor ------------------------------------------------------

export interface RunWindow {
  start: Date;
  end: Date;
  firstRun: boolean;
  /** True when the window was shortened to the catch-up limit, so the run says so instead of hiding a gap. */
  capped: boolean;
}

/**
 * The window a run reads. With no usable cursor, the first-run lookback. With a
 * cursor, the last successful window end less the overlap. Either way it is
 * capped at the catch-up limit.
 */
export function importWindow(now: Date, cursor: Date | null, firstRunHours: number): RunWindow {
  const firstRun = cursor === null;
  const requested = firstRun
    ? now.getTime() - Math.min(Math.max(firstRunHours, 1), FIRST_RUN_LOOKBACK_HOURS_MAX) * HOUR_MS
    : cursor.getTime() - OVERLAP_MINUTES * 60_000;
  const floor = now.getTime() - CATCH_UP_MAX_HOURS * HOUR_MS;
  const start = Math.max(requested, floor);
  return { start: new Date(start), end: new Date(now.getTime()), firstRun, capped: requested < floor };
}

/** Gmail's own search, bounded to the window in epoch seconds. Null for a blank query. */
export function windowedQuery(query: string, window: Pick<RunWindow, 'start' | 'end'>): string | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) return null;
  const after = Math.floor(window.start.getTime() / 1000);
  const before = Math.floor(window.end.getTime() / 1000);
  return `(${trimmed}) after:${after} before:${before}`;
}

/**
 * The cursor as stored: the window end, the policy version and an HMAC keyed
 * to this install. It holds no Gmail identifier. The HMAC binds it to the
 * install and the policy; it protects integrity, not secrecy.
 */
export function protectCursor(instanceId: string, policyVersion: string, at: Date): string {
  const body = `${at.toISOString()}|${policyVersion}`;
  return `${body}|${cursorMac(instanceId, body)}`;
}

/** The window end a stored cursor carries, or null when it is missing, tampered with or from another policy. */
export function openCursor(instanceId: string, token: string | null, policyVersion: string): Date | null {
  if (!token) return null;
  const parts = token.split('|');
  if (parts.length !== 3) return null;
  const [iso, policy, mac] = parts as [string, string, string];
  if (policy !== policyVersion) return null;
  const body = `${iso}|${policy}`;
  const expected = Buffer.from(cursorMac(instanceId, body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
}

function cursorMac(instanceId: string, body: string): string {
  return createHmac('sha256', `gmail-import-cursor:${instanceId}`).update(body).digest('base64url').slice(0, 43);
}

// ---- counts and failures ----------------------------------------------------

export function zeroCounts(): RunCounts {
  return { messages: 0, candidates: 0, imported: 0, review: 0, rejected: 0, duplicate: 0, failed: 0 };
}

/** Keeps only the known keys, as whole non-negative numbers. Anything else is dropped. */
export function sanitizeCounts(input: Partial<Record<string, unknown>> | null | undefined): RunCounts {
  const out = zeroCounts();
  for (const key of RUN_COUNT_KEYS) {
    const value = input?.[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) out[key] = value;
  }
  return out;
}

export function isFailureCategory(value: string): value is FailureCategory {
  return (FAILURE_CATEGORIES as readonly string[]).includes(value);
}

/** The run limits and look-back a consent given on the settings page records. Fixed here, and inside RUN_LIMIT_MAX. */
export const CONSENT_RUN_LIMITS: RunLimits = { maxMessages: 25, maxCandidates: 25, maxImported: 10 };
export const CONSENT_LOOKBACK_HOURS = 168;

export const MAX_REPORTED_LINES = 20;
/** The longest address accepted, in characters (the usual email maximum). */
export const MAX_ADDRESS_CHARS = 254;
/** The longest text the sender field accepts: the cap on senders times a long address, with room for line breaks. */
export const SENDER_TEXT_MAX_CHARS = 30_000;

export type SenderLines =
  | { ok: true; senders: string[] }
  | { ok: false; reason: 'invalid' | 'too-many'; badLines: number[] };

/**
 * The sender addresses typed on the settings page, one per line. Any bad line refuses the whole list, so nothing is
 * kept from a partly valid list. Error results carry line numbers only, never the values.
 */
export function parseSenderLines(text: string): SenderLines {
  const senders = new Set<string>();
  const badLines: number[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (raw.trim().length === 0) return;
    const value = raw.trim().length > MAX_ADDRESS_CHARS ? null : canonicalSender(raw);
    if (value) senders.add(value); else badLines.push(index + 1);
  });
  // At most 20 line numbers are returned, so a long list of mistakes stays readable on the page.
  if (badLines.length > 0) return { ok: false, reason: 'invalid', badLines: badLines.slice(0, MAX_REPORTED_LINES) };
  if (senders.size > ALLOWLIST_MAX_ENTRIES) return { ok: false, reason: 'too-many', badLines: [] };
  return { ok: true, senders: [...senders].sort() };
}
