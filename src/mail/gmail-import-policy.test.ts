import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALLOWLIST_MAX_ENTRIES,
  CATCH_UP_MAX_HOURS,
  CONSENT_LOOKBACK_HOURS,
  CONSENT_RUN_LIMITS,
  RunLimitsSchema,
  MAX_ADDRESS_CHARS,
  MAX_REPORTED_LINES,
  parseSenderLines,
  GMAIL_AUTO_IMPORT_ENABLED,
  GMAIL_IMPORT_POLICY_VERSION,
  OVERLAP_MINUTES,
  RELEVANCE_POLICY,
  allowlistDigest,
  buildAllowlist,
  buildConsent,
  cursorAheadOfClock,
  canonicalDomain,
  canonicalSender,
  checkConsent,
  importGate,
  importWindow,
  openCursor,
  parseImportSettings,
  protectCursor,
  sanitizeCounts,
  senderApproved,
  windowedQuery,
  zeroCounts,
  type GmailImportSettings,
  type RunLimits,
} from './gmail-import-policy';
import { localDayKey } from './gmail-daily';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-21T12:00:00.000Z');
const LIMITS: RunLimits = { maxMessages: 25, maxCandidates: 25, maxImported: 10 };
const INSTANCE = 'install-test-1';

/** A settings value as it would be stored after the person consented to an allowlist. */
function consentedSettings(allowlist = { senders: ['jobs@example.test'], domains: [] as string[] }): GmailImportSettings {
  return {
    consent: buildConsent({ consentedAt: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS, allowlist }),
    allowlist,
  };
}

describe('Gmail automatic import: feature flag', () => {
  it('is off by default, and on only when the environment sets it to true', () => {
    assert.equal(GMAIL_AUTO_IMPORT_ENABLED, process.env.GMAIL_AUTO_IMPORT_ENABLED === 'true');
    if (process.env.GMAIL_AUTO_IMPORT_ENABLED === undefined) assert.equal(GMAIL_AUTO_IMPORT_ENABLED, false);
  });

  it('refuses every run while the flag is off, even with consent, allowlist, connection and query', () => {
    const gate = importGate({ flag: false, settings: consentedSettings(), connected: true, query: 'from:jobs' });
    assert.deepEqual(gate, { run: false, reason: 'flag-off' });
  });

  it('refuses a flag that is not exactly true, so a legacy or odd value cannot open it', () => {
    for (const flag of [undefined, null, 1, 'true', 'on'] as unknown[]) {
      const gate = importGate({ flag: flag as boolean, settings: consentedSettings(), connected: true, query: 'from:jobs' });
      assert.deepEqual(gate, { run: false, reason: 'flag-off' }, `flag ${String(flag)}`);
    }
  });

  it('opens only when every condition holds and the flag is on', () => {
    assert.deepEqual(importGate({ flag: true, settings: consentedSettings(), connected: true, query: 'from:jobs' }), { run: true });
  });
});

describe('Gmail automatic import: legacy and malformed settings', () => {
  it('reads a missing setting as never consented', () => {
    const parsed = parseImportSettings(null);
    assert.equal(parsed.malformed, false);
    assert.deepEqual(checkConsent(parsed.settings), { ok: false, reason: 'missing' });
  });

  it('reads a malformed setting as never consented and says so', () => {
    const parsed = parseImportSettings({ consent: { mode: 'auto' }, allowlist: 'everyone' });
    assert.equal(parsed.malformed, true);
    assert.equal(parsed.settings.consent, null);
    assert.deepEqual(parsed.settings.allowlist, { senders: [], domains: [] });
  });

  it('refuses unknown keys anywhere in the stored value', () => {
    const consent = consentedSettings().consent!;
    const parsed = parseImportSettings({ consent: { ...consent, secretSauce: true }, allowlist: { senders: [], domains: [] } });
    assert.equal(parsed.malformed, true);
  });
});

describe('Gmail automatic import: consent', () => {
  it('is valid when built from an allowlist and checked unchanged', () => {
    assert.deepEqual(checkConsent(consentedSettings()), { ok: true });
  });

  it('is not given by an empty allowlist', () => {
    assert.throws(() => buildConsent({ consentedAt: NOW, timezone: 'UTC', firstRunLookbackHours: 24, limits: LIMITS, allowlist: { senders: [], domains: [] } }), /allowlist/);
  });

  it('refuses an unknown time zone', () => {
    assert.throws(() => buildConsent({ consentedAt: NOW, timezone: 'Mars/Olympus', firstRunLookbackHours: 24, limits: LIMITS, allowlist: { senders: ['a@example.test'], domains: [] } }), /time zone/);
  });

  it('is stale when it was given under another policy version', () => {
    assert.deepEqual(checkConsent(consentedSettings(), 'gmail-import-v2'), { ok: false, reason: 'stale-policy' });
  });

  it('is stale when a material field changes after consent, such as the limits', () => {
    const settings = consentedSettings();
    const tampered = { ...settings, consent: { ...settings.consent!, limits: { ...LIMITS, maxImported: 25 } } };
    assert.deepEqual(checkConsent(tampered), { ok: false, reason: 'changed' });
  });

  it('is stale when the first-run lookback or the time zone changes', () => {
    const settings = consentedSettings();
    assert.deepEqual(checkConsent({ ...settings, consent: { ...settings.consent!, firstRunLookbackHours: 168 } }), { ok: false, reason: 'changed' });
    assert.deepEqual(checkConsent({ ...settings, consent: { ...settings.consent!, timezone: 'UTC' } }), { ok: false, reason: 'changed' });
  });

  it('is stale when the allowlist scope changes, such as a domain added to a sender-only consent', () => {
    const settings = consentedSettings();
    const widened = { ...settings, allowlist: { senders: ['jobs@example.test'], domains: ['example.test'] } };
    assert.deepEqual(checkConsent(widened), { ok: false, reason: 'scope-changed' });
  });

  it('is refused when the allowlist is emptied', () => {
    const settings = consentedSettings();
    assert.deepEqual(checkConsent({ ...settings, allowlist: { senders: [], domains: [] } }), { ok: false, reason: 'no-allowlist' });
  });

  it('is separate from the Gmail connection: an unconnected account is refused even with consent', () => {
    assert.deepEqual(importGate({ flag: true, settings: consentedSettings(), connected: false, query: 'from:jobs' }), { run: false, reason: 'not-connected' });
  });

  it('needs a non-blank query', () => {
    assert.deepEqual(importGate({ flag: true, settings: consentedSettings(), connected: true, query: '   ' }), { run: false, reason: 'no-query' });
  });

  it('fixes the relevance policy to high confidence only', () => {
    assert.equal(consentedSettings().consent!.relevancePolicy, RELEVANCE_POLICY);
    assert.equal(RELEVANCE_POLICY, 'high-confidence-only');
  });
});

describe('Gmail automatic import: allowlist', () => {
  it('canonicalises a sender to lower case and trims it', () => {
    assert.equal(canonicalSender('  Jobs@Example.TEST '), 'jobs@example.test');
  });

  it('refuses a wildcard, a display name, a bare word and an internationalised form', () => {
    for (const bad of ['*@example.test', 'Jobs <jobs@example.test>', 'jobs', 'jobs@', '@@example.test', 'jobs@מייל.test']) {
      assert.equal(canonicalSender(bad), null, bad);
    }
  });

  it('refuses a wildcard domain, a bare label and an address given as a domain', () => {
    for (const bad of ['*.example.test', 'example', 'jobs@example.test', '192.168.0.1', '']) {
      assert.equal(canonicalDomain(bad), null, bad);
    }
    assert.equal(canonicalDomain('@Example.test'), 'example.test');
  });

  it('counts refused values without returning them', () => {
    const edit = buildAllowlist({ senders: ['good@example.test', '*@bad.test', 'good@example.test'], domains: ['example.test', 'nope'] });
    assert.deepEqual(edit.allowlist, { senders: ['good@example.test'], domains: ['example.test'] });
    assert.equal(edit.refused, 2);
    assert.equal(JSON.stringify(edit).includes('bad.test'), false);
    assert.equal(JSON.stringify(edit).includes('nope'), false);
  });

  it('flags a list over the cap, so it is never stored', () => {
    const over = Array.from({ length: ALLOWLIST_MAX_ENTRIES + 1 }, (_, i) => `u${i}@example.test`);
    assert.equal(buildAllowlist({ senders: over, domains: [] }).tooMany, true);
    assert.equal(buildAllowlist({ senders: over.slice(1), domains: [] }).tooMany, false);
  });

  it('caps the number of entries', () => {
    const many = Array.from({ length: ALLOWLIST_MAX_ENTRIES + 1 }, (_, i) => `u${i}@example.test`);
    assert.equal(parseImportSettings({ consent: null, allowlist: { senders: many, domains: [] } }).malformed, true);
  });

  it('an approved sender does not approve its domain', () => {
    const allowlist = { senders: ['jobs@example.test'], domains: [] as string[] };
    assert.equal(senderApproved(allowlist, 'jobs@example.test'), true);
    assert.equal(senderApproved(allowlist, 'hr@example.test'), false);
  });

  it('an approved domain covers its addresses, but not a subdomain', () => {
    const allowlist = { senders: [] as string[], domains: ['example.test'] };
    assert.equal(senderApproved(allowlist, 'hr@example.test'), true);
    assert.equal(senderApproved(allowlist, 'hr@mail.example.test'), false);
  });

  it('a query match alone approves nothing', () => {
    const allowlist = { senders: [] as string[], domains: [] as string[] };
    assert.equal(senderApproved(allowlist, 'jobs@example.test'), false);
  });
});

describe('Gmail automatic import: window and cursor', () => {
  it('reads the first-run lookback when there is no cursor: 24 hours by default', () => {
    const window = importWindow(NOW, null, 24);
    assert.equal(window.firstRun, true);
    assert.equal(NOW.getTime() - window.start.getTime(), 24 * HOUR);
    assert.equal(window.capped, false);
  });

  it('allows a lookback up to seven days and no more', () => {
    assert.equal(NOW.getTime() - importWindow(NOW, null, 168).start.getTime(), 168 * HOUR);
    assert.equal(NOW.getTime() - importWindow(NOW, null, 400).start.getTime(), 168 * HOUR, 'a larger value is clamped to the maximum');
  });

  it('starts a later run before the last success by the overlap', () => {
    const cursor = new Date(NOW.getTime() - 5 * HOUR);
    const window = importWindow(NOW, cursor, 24);
    assert.equal(window.firstRun, false);
    assert.equal(window.start.getTime(), cursor.getTime() - OVERLAP_MINUTES * 60_000);
    assert.equal(window.end.getTime(), NOW.getTime());
  });

  it('a cursor later than the clock is detected, so a run refuses to start', () => {
    assert.equal(cursorAheadOfClock(new Date(NOW.getTime() + HOUR), NOW), true);
    assert.equal(cursorAheadOfClock(NOW, NOW), false);
    assert.equal(cursorAheadOfClock(new Date(NOW.getTime() - HOUR), NOW), false);
  });

  it('caps a catch-up after the machine was off, and says so', () => {
    const cursor = new Date(NOW.getTime() - 30 * 24 * HOUR);
    const window = importWindow(NOW, cursor, 24);
    assert.equal(window.capped, true);
    assert.equal(NOW.getTime() - window.start.getTime(), CATCH_UP_MAX_HOURS * HOUR);
  });

  it('keeps 24-hour windows exactly 24 hours across the spring and autumn time changes', () => {
    // Windows are measured in instants, so a change of clocks does not stretch or shorten them.
    for (const at of ['2026-03-29T01:00:00.000Z', '2026-10-25T01:00:00.000Z']) {
      const window = importWindow(new Date(at), null, 24);
      assert.equal(window.end.getTime() - window.start.getTime(), 24 * HOUR, at);
    }
  });

  it('names the local day in the consent time zone across a clock change', () => {
    // Berlin moves its clocks on 2026-03-29. 23:30 UTC on the 28th is 00:30 local on the 29th; 21:30 UTC is still the 28th locally.
    assert.equal(localDayKey(new Date('2026-03-28T23:30:00.000Z'), 'Europe/Berlin'), '2026-03-29');
    assert.equal(localDayKey(new Date('2026-03-28T21:30:00.000Z'), 'Europe/Berlin'), '2026-03-28');
  });

  it('builds the Gmail query bounded to the window in epoch seconds, and refuses a blank query', () => {
    const window = importWindow(NOW, null, 24);
    assert.equal(windowedQuery('from:jobs', window), `(from:jobs) after:${Math.floor(window.start.getTime() / 1000)} before:${Math.floor(NOW.getTime() / 1000)}`);
    assert.equal(windowedQuery('  ', window), null);
  });
});

describe('Gmail automatic import: protected cursor', () => {
  it('round-trips the window end for the same install and policy', () => {
    const token = protectCursor(INSTANCE, GMAIL_IMPORT_POLICY_VERSION, NOW);
    assert.equal(openCursor(INSTANCE, token, GMAIL_IMPORT_POLICY_VERSION)?.getTime(), NOW.getTime());
  });

  it('holds only a time, the policy and a keyed hash: no Gmail identifier', () => {
    const token = protectCursor(INSTANCE, GMAIL_IMPORT_POLICY_VERSION, NOW);
    assert.match(token, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\|gmail-import-v1\|[A-Za-z0-9_-]{43}$/);
  });

  it('refuses a tampered time, a tampered hash, another install or another policy', () => {
    const token = protectCursor(INSTANCE, GMAIL_IMPORT_POLICY_VERSION, NOW);
    const [iso, policy, mac] = token.split('|') as [string, string, string];
    assert.equal(openCursor(INSTANCE, `2026-01-01T00:00:00.000Z|${policy}|${mac}`, GMAIL_IMPORT_POLICY_VERSION), null);
    assert.equal(openCursor(INSTANCE, `${iso}|${policy}|${'A'.repeat(43)}`, GMAIL_IMPORT_POLICY_VERSION), null);
    assert.equal(openCursor('another-install', token, GMAIL_IMPORT_POLICY_VERSION), null);
    assert.equal(openCursor(INSTANCE, token, 'gmail-import-v2'), null);
  });

  it('treats a missing or garbled token as no cursor, which means the first-run lookback', () => {
    for (const bad of [null, '', 'not-a-token', 'a|b', 'x|y|z|w']) {
      assert.equal(openCursor(INSTANCE, bad, GMAIL_IMPORT_POLICY_VERSION), null);
    }
  });
});

describe('Gmail automatic import: run counts', () => {
  it('starts from zero for every key', () => {
    assert.deepEqual(zeroCounts(), { messages: 0, candidates: 0, imported: 0, review: 0, rejected: 0, duplicate: 0, failed: 0 });
  });

  it('keeps only known keys as whole non-negative numbers', () => {
    const counts = sanitizeCounts({ messages: 4, candidates: -1, imported: 1.5, review: 2, subject: 'secret', sender: 'a@b.test' });
    assert.deepEqual(counts, { messages: 4, candidates: 0, imported: 0, review: 2, rejected: 0, duplicate: 0, failed: 0 });
    assert.equal(JSON.stringify(counts).includes('secret'), false);
  });
});

describe('Gmail automatic import: no job, no application, no AI, no network, no scheduler', () => {
  const dir = join(__dirname);
  const modules = ['gmail-import-policy.ts', 'gmail-import-store.ts'];

  it('the modules never create a job or touch an application or AI', () => {
    const forbidden = /prisma\.(job|applicationPack|jobStageEvent)\b|classifyJob|ai-runtime|sendAlert|\bfetch\(|posting-url|processNormalizedJobs|runImportJob|gmail-daily-job/;
    for (const name of modules) {
      const source = readFileSync(join(dir, name), 'utf8');
      assert.equal(forbidden.test(source), false, `${name} must not reach jobs, AI, network or the scheduler`);
    }
  });

  it('no log line in the modules carries an allowlist value', () => {
    for (const name of modules) {
      const source = readFileSync(join(dir, name), 'utf8');
      const logs = source.match(/logger\.\w+\([^;]*\)/g) ?? [];
      for (const line of logs) {
        assert.equal(/sender|domain|senders|domains|allowlist|address|email/i.test(line), false, `${name}: ${line}`);
      }
    }
  });

  it('with the flag off, the settings page and the run entry points read no import settings before the flag check', () => {
    const settings = readFileSync(join(dir, '..', 'web', 'routes', 'settings.tsx'), 'utf8');
    const run = readFileSync(join(dir, 'gmail-import-run.ts'), 'utf8');
    assert.match(settings, /async function importPanelState[\s\S]*?if \(!GMAIL_AUTO_IMPORT_ENABLED\) return[\s\S]*?readImportSettings\(\)/);
    assert.match(run, /export async function previewImport[\s\S]*?if \(!deps\.flag\) return \{ ok: false, reason: 'flag-off' \};\n  const \{ settings \} = await readImportSettings\(\);/);
    assert.match(run, /export async function runImport[\s\S]*?if \(!deps\.flag\) return \{ ok: false, reason: 'flag-off' \};\n/);
  });

  it('the scheduler registers only the flag-gated beat, never the store or a run directly', () => {
    const index = readFileSync(join(dir, '..', 'index.ts'), 'utf8');
    const beat = readFileSync(join(dir, '..', 'jobs', 'gmail-import-beat.ts'), 'utf8');
    assert.equal(/gmail-import-store|beginImportRun|runImport\b/.test(index), false);
    // One import of the beat and one registration of it, nothing else from the import modules.
    assert.equal((index.match(/runGmailImportBeat/g) ?? []).length, 2);
    // The flag is the first decision the beat makes: with it off, nothing else runs.
    assert.match(beat, /export async function runGmailImportBeat[\s\S]*?\{\n  if \(!deps\.flag\) return 'flag-off';\n  if \(running\) return 'busy';/);
  });
});

describe('Gmail automatic import: version', () => {
  it('states the policy version the ADRs cite', () => {
    assert.equal(GMAIL_IMPORT_POLICY_VERSION, 'gmail-import-v1');
    assert.deepEqual(sanitizeCounts(undefined), zeroCounts());
    assert.ok(canonicalDomain('example.test'));
  });
});

describe('Gmail import settings: the sender list and the consent limits', () => {
  it('trims, lowercases, drops blank lines and duplicates, and sorts', () => {
    const r = parseSenderLines('  Zed@Example-Private.Test \n\nalpha@example-private.test\r\nzed@example-private.test');
    assert.deepEqual(r, { ok: true, senders: ['alpha@example-private.test', 'zed@example-private.test'] });
  });

  it('a bad line refuses the whole list and names only its line numbers', () => {
    const r = parseSenderLines('ok@example-private.test\nnot an address\n*@example-private.test');
    assert.deepEqual(r, { ok: false, reason: 'invalid', badLines: [2, 3] });
    assert.equal(JSON.stringify(r).includes('not an address'), false, 'no value in the error');
  });

  it('a bare domain, a wildcard and an address with a second @ are all refused', () => {
    assert.deepEqual(parseSenderLines('example-private.test'), { ok: false, reason: 'invalid', badLines: [1] });
    assert.deepEqual(parseSenderLines('*@example-private.test'), { ok: false, reason: 'invalid', badLines: [1] });
    assert.deepEqual(parseSenderLines('a@b@example-private.test'), { ok: false, reason: 'invalid', badLines: [1] });
  });

  it('an empty list is valid and has no senders', () => {
    assert.deepEqual(parseSenderLines(''), { ok: true, senders: [] });
  });

  it('the consent limits sit inside the caps, so a consent given on the form is always storable', () => {
    assert.equal(RunLimitsSchema.safeParse(CONSENT_RUN_LIMITS).success, true);
    assert.equal(CONSENT_LOOKBACK_HOURS, 168, 'seven days: the most the policy allows for a first run');
  });
});

describe('sender input limits', () => {
  it('an address of exactly the maximum length is kept; one character more is refused', () => {
    const tail = '@example-private.test';
    const atLimit = `${'a'.repeat(MAX_ADDRESS_CHARS - tail.length)}${tail}`;
    assert.equal(atLimit.length, MAX_ADDRESS_CHARS);
    assert.equal(parseSenderLines(atLimit).ok, true);
    const over = parseSenderLines(`${atLimit}a`);
    assert.equal(over.ok, false);
    assert.deepEqual(over.ok ? [] : over.badLines, [1]);
  });

  it('at most twenty bad line numbers are reported, however many lines are wrong', () => {
    const text = Array.from({ length: 30 }, (_, i) => `not-an-address-${i}`).join('\n');
    const r = parseSenderLines(text);
    assert.equal(r.ok, false);
    assert.equal(r.ok ? 0 : r.badLines.length, MAX_REPORTED_LINES);
  });
});

describe('exact allowlist binding: consent is for these addresses and domains, not only their scope', () => {
  const TIMEZONE = 'Europe/Berlin';
  const consentFor = (allowlist: { senders: string[]; domains: string[] }) => ({
    consent: buildConsent({ consentedAt: NOW, timezone: TIMEZONE, firstRunLookbackHours: 24, limits: LIMITS, allowlist }),
    allowlist,
  });
  const check = (consented: GmailImportSettings, changed: { senders: string[]; domains: string[] }) =>
    checkConsent({ consent: consented.consent, allowlist: changed });
  const A = { senders: ['jobs@indeed.com'], domains: [] as string[] };

  it('the same list still passes', () => {
    assert.equal(checkConsent(consentFor(A)).ok, true);
  });

  it('a changed address is refused as changed', () => {
    assert.deepEqual(check(consentFor(A), { senders: ['alerts@indeed.com'], domains: [] }), { ok: false, reason: 'changed' });
  });

  it('an added address is refused as changed', () => {
    assert.deepEqual(check(consentFor(A), { senders: ['jobs@indeed.com', 'alerts@linkedin.com'], domains: [] }), { ok: false, reason: 'changed' });
  });

  it('a removed address is refused as changed', () => {
    const two = { senders: ['jobs@indeed.com', 'alerts@linkedin.com'], domains: [] as string[] };
    assert.deepEqual(check(consentFor(two), A), { ok: false, reason: 'changed' });
  });

  it('a changed domain with the same scope is refused as changed', () => {
    const d1 = { senders: [] as string[], domains: ['example.test'] };
    assert.deepEqual(check(consentFor(d1), { senders: [], domains: ['example.org'] }), { ok: false, reason: 'changed' });
  });

  it('the same addresses in another order still pass: order does not change the list', () => {
    const two = { senders: ['alerts@linkedin.com', 'jobs@indeed.com'], domains: [] as string[] };
    assert.equal(check(consentFor(two), { senders: ['jobs@indeed.com', 'alerts@linkedin.com'], domains: [] }).ok, true);
  });

  it('letter case, spaces and duplicates do not change the digest', () => {
    const plain = allowlistDigest({ senders: ['jobs@indeed.com'], domains: [] });
    assert.equal(allowlistDigest({ senders: ['  JOBS@Indeed.com '], domains: [] }), plain);
    assert.equal(allowlistDigest({ senders: ['jobs@indeed.com', 'JOBS@indeed.com ', ' jobs@indeed.com'], domains: [] }), plain);
    assert.equal(allowlistDigest({ senders: [], domains: [' Example.TEST '] }), allowlistDigest({ senders: [], domains: ['example.test'] }));
  });

  it('a sender and a domain are different lists, even with the same text', () => {
    assert.notEqual(allowlistDigest({ senders: ['x.test'], domains: [] }), allowlistDigest({ senders: [], domains: ['x.test'] }));
  });

  it('a consent stored without the digest does not parse, so it reads as no consent', () => {
    const { consent } = consentFor(A);
    const { allowlistDigest: _omitted, ...withoutDigest } = consent as unknown as Record<string, unknown>;
    void _omitted;
    const parsed = parseImportSettings({ consent: withoutDigest, allowlist: A });
    assert.equal(parsed.settings.consent, null);
  });
});

