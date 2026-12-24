import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { importBeatDue, runGmailImportBeat, IMPORT_EVERY_MS, RETRY_AFTER_FAILURE_MS, type ImportBeatState } from './gmail-import-beat';
import { buildConsent, scheduledSkipReason, type GmailImportSettings, type RunLimits } from '../mail/gmail-import-policy';
import { runImportWithWiring, type WiringLoaders } from '../mail/gmail-import-production';

/* The scheduled import's decisions. Pure: the clock and an injected state decide; no database, no Gmail, no Keychain. */

const NOW = new Date('2026-12-22T10:00:00Z');
const HOUR = 60 * 60_000;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const state = (over: Partial<ImportBeatState> = {}): ImportBeatState => ({ lastSuccessAt: null, lastAttemptAt: null, lastAttemptFailed: false, ...over });

describe('importBeatDue: daily, at most one run, with a cooldown after a failure', () => {
  it('a first run is due', () => {
    assert.equal(importBeatDue(state(), NOW), true);
  });

  it('a run that succeeded two hours ago is not due', () => {
    assert.equal(importBeatDue(state({ lastSuccessAt: ago(2 * HOUR), lastAttemptAt: ago(2 * HOUR) }), NOW), false);
  });

  it('a run that succeeded a day ago is due', () => {
    assert.equal(importBeatDue(state({ lastSuccessAt: ago(IMPORT_EVERY_MS), lastAttemptAt: ago(IMPORT_EVERY_MS) }), NOW), true);
  });

  it('many missed days are still one due run, never one per day', () => {
    assert.equal(importBeatDue(state({ lastSuccessAt: ago(10 * IMPORT_EVERY_MS), lastAttemptAt: ago(10 * IMPORT_EVERY_MS) }), NOW), true);
  });

  it('a failed attempt ten minutes ago waits out the cooldown', () => {
    assert.equal(importBeatDue(state({ lastAttemptAt: ago(10 * 60_000), lastAttemptFailed: true }), NOW), false);
  });

  it('a failed attempt is retried once the cooldown has passed, while the day is still due', () => {
    assert.equal(importBeatDue(state({ lastSuccessAt: ago(IMPORT_EVERY_MS + HOUR), lastAttemptAt: ago(RETRY_AFTER_FAILURE_MS + 1), lastAttemptFailed: true }), NOW), true);
  });
});

describe('runGmailImportBeat: flag off does nothing at all', () => {
  it('with the flag off it returns before reading state or starting a run', async () => {
    let touched = 0;
    const result = await runGmailImportBeat(NOW, {
      flag: false,
      gate: async () => null,
      state: async () => { touched += 1; return state(); },
      run: async () => { touched += 1; return { ok: true }; },
    });
    assert.equal(result, 'flag-off');
    assert.equal(touched, 0);
  });
});

describe('runGmailImportBeat: flag on', () => {
  it('a due beat runs once and reports ran', async () => {
    let runs = 0;
    const result = await runGmailImportBeat(NOW, { flag: true, gate: async () => null, state: async () => state(), run: async () => { runs += 1; return { ok: true }; } });
    assert.equal(result, 'ran');
    assert.equal(runs, 1);
  });

  it('a beat that is not due does not start a run', async () => {
    let runs = 0;
    const result = await runGmailImportBeat(NOW, { flag: true, gate: async () => null, state: async () => state({ lastSuccessAt: ago(HOUR), lastAttemptAt: ago(HOUR) }), run: async () => { runs += 1; return { ok: true }; } });
    assert.equal(result, 'not-due');
    assert.equal(runs, 0);
  });

  it('a failed run is reported by its reason code, never thrown, and the beat survives', async () => {
    const result = await runGmailImportBeat(NOW, { flag: true, gate: async () => null, state: async () => state(), run: async () => ({ ok: false, reason: 'quota' }) });
    assert.equal(result, 'failed');
  });

  it('an error inside the run is caught and reported as failed; only its name is logged', async () => {
    const result = await runGmailImportBeat(NOW, { flag: true, gate: async () => null, state: async () => state(), run: async () => { throw new TypeError('synthetic'); } });
    assert.equal(result, 'failed');
  });

  it('no overlap: a beat that starts while a run is in flight returns busy and starts nothing', async () => {
    let release: () => void = () => {};
    let runs = 0;
    const deps = {
      flag: true,
      gate: async () => null,
      state: async () => state(),
      run: () => { runs += 1; return new Promise<{ ok: boolean }>((resolve) => { release = () => resolve({ ok: true }); }); },
    };
    const first = runGmailImportBeat(NOW, deps);
    await new Promise((r) => setImmediate(r));
    const second = await runGmailImportBeat(NOW, deps);
    assert.equal(second, 'busy');
    release();
    assert.equal(await first, 'ran');
    assert.equal(runs, 1);
  });
});

/* Consent and allowlist are checked before any credential, token or Gmail access. */

const LIMITS: RunLimits = { maxMessages: 25, maxCandidates: 25, maxImported: 10 };
const ALLOW = { senders: ['jobs@example.test'], domains: [] as string[] };
const consented = (): GmailImportSettings => ({
  consent: buildConsent({ consentedAt: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS, allowlist: ALLOW }),
  allowlist: ALLOW,
});
const NO_CONSENT: GmailImportSettings = { consent: null, allowlist: { senders: [], domains: [] } };
const CONSENT_NO_LIST: GmailImportSettings = { consent: consented().consent, allowlist: { senders: [], domains: [] } };

/** Counts every credential, token and profile call the production wiring makes. */
function spyLoaders() {
  const calls = { credential: 0, clientSecret: 0, profile: 0, accessToken: 0, query: 0 };
  const loaders: WiringLoaders = {
    settings: async () => consented(),
    credential: async () => { calls.credential += 1; return null; },
    clientSecret: async () => { calls.clientSecret += 1; return null; },
    profiles: async () => { calls.profile += 1; return { ok: false, reason: 'no-profile' }; },
    accessToken: async () => { calls.accessToken += 1; throw new Error('token'); },
    query: async () => { calls.query += 1; return 'q'; },
  };
  return { loaders, calls };
}

describe('scheduledSkipReason: what stops a scheduled run before it reads anything', () => {
  it('no consent is no-consent, and so is a fresh install with an empty allowlist', () => {
    assert.equal(scheduledSkipReason(NO_CONSENT), 'no-consent');
  });

  it('consent with an empty allowlist is no-allowlist', () => {
    assert.equal(scheduledSkipReason(CONSENT_NO_LIST), 'no-allowlist');
  });

  it('valid consent and allowlist pass the check', () => {
    assert.equal(scheduledSkipReason(consented()), null);
  });
});

describe('runGmailImportBeat: skipped without consent or allowlist, with no credential, token or Gmail access', () => {
  for (const [name, settings, expected] of [
    ['no consent', NO_CONSENT, 'skipped-no-consent'],
    ['consent with an empty allowlist', CONSENT_NO_LIST, 'skipped-no-allowlist'],
  ] as const) {
    it(`${name}: returns ${expected}, calls nothing, and does not fail`, async () => {
      const { loaders, calls } = spyLoaders();
      let runs = 0;
      let fetches = 0;
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async () => { fetches += 1; throw new Error('no network in this test'); }) as typeof fetch;
      try {
        const result = await runGmailImportBeat(NOW, {
          flag: true,
          state: async () => state(),
          gate: async () => scheduledSkipReason(settings),
          run: (now) => { runs += 1; return runImportWithWiring({ now, flag: true }, loaders); },
        });
        assert.equal(result, expected);
        assert.notEqual(result, 'failed');
        assert.equal(runs, 0, 'the run is never started');
        assert.deepEqual(calls, { credential: 0, clientSecret: 0, profile: 0, accessToken: 0, query: 0 }, 'no credential, token or query is read');
        assert.equal(fetches, 0, 'no Gmail or OAuth request is made');
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  }
});

describe('runGmailImportBeat: with valid consent and allowlist the run starts as before', () => {
  it('the gate passes, the run starts, and the credential is read once', async () => {
    const { loaders, calls } = spyLoaders();
    let runs = 0;
    const result = await runGmailImportBeat(NOW, {
      flag: true,
      state: async () => state(),
      gate: async () => scheduledSkipReason(consented()),
      run: (now) => { runs += 1; return runImportWithWiring({ now, flag: true }, loaders); },
    });
    assert.equal(runs, 1);
    assert.equal(calls.credential, 1);
    // No credential in this test, so the run stops at the connection check, as it did before.
    assert.equal(result, 'failed');
  });
});

