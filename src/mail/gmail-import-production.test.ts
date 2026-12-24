import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { wireRunDeps, type WiringLoaders } from './gmail-import-production';
import { buildConsent, GMAIL_AUTO_IMPORT_ENABLED, type GmailImportSettings } from './gmail-import-policy';
import type { RelevanceContext } from './gmail-import-plan';

/* Production wiring with fakes only: no Keychain, no network, no profile table. Each refusal comes before any token request or run. */

const context = { profile: { id: 1, countries: [], regions: [], cities: [], workplace: [], includedTitles: [], excludedTerms: [], seniority: [], careerSourceId: null }, careerItems: [], claims: [] } as RelevanceContext;
const otherContext = { ...context, profile: { ...context.profile, id: 2 } } as RelevanceContext;
const credential = { clientId: 'synthetic-client', refreshToken: 'synthetic-refresh' } as never;

const ALLOWLIST = { senders: ['jobs-alerts@indeed.com'], domains: [] as string[] };
const CONSENTED: GmailImportSettings = {
  consent: buildConsent({ consentedAt: new Date('2026-12-21T12:00:00.000Z'), timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: { maxMessages: 25, maxCandidates: 25, maxImported: 10 }, allowlist: ALLOWLIST }),
  allowlist: ALLOWLIST,
};

function loaders(over: Partial<WiringLoaders> & { calls?: string[] } = {}): WiringLoaders & { calls: string[] } {
  const calls: string[] = over.calls ?? [];
  return {
    calls,
    settings: async () => CONSENTED,
    credential: async () => { calls.push('credential'); return credential; },
    clientSecret: async () => { calls.push('clientSecret'); return 'synthetic-secret'; },
    accessToken: async () => { calls.push('accessToken'); return 'synthetic-access'; },
    query: async () => 'from:(jobs-alerts@indeed.com)',
    profiles: async () => { calls.push('profiles'); return { ok: true, contexts: [context, otherContext] }; },
    ...over,
  };
}

describe('production wiring: every refusal is before any token request and any run', () => {
  it('not connected: refused, and neither the secret, the profile nor the token is asked for', async () => {
    const l = loaders({ credential: async () => null });
    assert.deepEqual(await wireRunDeps({ now: new Date() }, l), { ok: false, reason: 'not-connected' });
    assert.deepEqual(l.calls, []);
  });

  it('no client secret: refused before the profile or the token', async () => {
    const l = loaders({ clientSecret: async () => null });
    assert.deepEqual(await wireRunDeps({ now: new Date() }, l), { ok: false, reason: 'no-client-secret' });
    assert.ok(!l.calls.includes('accessToken'));
  });

  it('no active profile: refused, and no token is requested', async () => {
    const l = loaders({ profiles: async () => ({ ok: false, reason: 'no-profile' }) });
    assert.deepEqual(await wireRunDeps({ now: new Date() }, l), { ok: false, reason: 'no-profile' });
    assert.ok(!l.calls.includes('accessToken'));
  });

  it('several active profiles are normal: every one reaches the run, and the token is still requested', async () => {
    const l = loaders();
    const result = await wireRunDeps({ now: new Date() }, l);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.deps.judgeContexts, [context, otherContext]);
    assert.ok(l.calls.includes('accessToken'));
  });

  it('a token that cannot be refreshed is an authorization refusal, and the error text is not returned', async () => {
    const l = loaders({ accessToken: async () => { throw new Error('refresh token synthetic-refresh rejected'); } });
    const result = await wireRunDeps({ now: new Date() }, l);
    assert.deepEqual(result, { ok: false, reason: 'authorization' });
    assert.ok(!JSON.stringify(result).includes('synthetic'));
  });
});

describe('production wiring: a complete set gives the run its dependencies, with the flag constant as its default', () => {
  it('uses the saved query, the single profile, the token, and the flag constant (off by default)', async () => {
    const now = new Date('2026-12-22T09:00:00Z');
    const result = await wireRunDeps({ now }, loaders());
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.deps.accessToken, 'synthetic-access');
    assert.equal(result.deps.query, 'from:(jobs-alerts@indeed.com)');
    assert.equal(result.deps.connected, true);
    assert.equal(result.deps.flag, GMAIL_AUTO_IMPORT_ENABLED);
    assert.equal(result.deps.now, now);
    assert.deepEqual(result.deps.judgeContexts, [context, otherContext]);
  });

  it('a caller can pass the flag explicitly, but the default is the constant', async () => {
    const result = await wireRunDeps({ now: new Date(), flag: true }, loaders());
    assert.equal(result.ok && result.deps.flag, true);
  });
});

describe('wireRunDeps: without consent or an allowlist, nothing is read', () => {
  const NONE: Record<string, GmailImportSettings> = {
    'no consent': { consent: null, allowlist: { senders: [], domains: [] } },
    'an empty allowlist': { consent: CONSENTED.consent, allowlist: { senders: [], domains: [] } },
  };
  for (const [name, settings] of Object.entries(NONE)) {
    it(`${name}: refused before the credential, secret, profile, token or query is read`, async () => {
      const calls: string[] = [];
      const l = loaders({ calls, settings: async () => settings, credential: async () => { calls.push('credential'); return credential; } });
      const result = await wireRunDeps({ now: new Date(), flag: true }, l);
      assert.deepEqual(result, { ok: false, reason: name === 'no consent' ? 'no-consent' : 'no-allowlist' });
      assert.deepEqual(calls, [], 'no loader is called');
    });
  }
});
