import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GmailReadError, type GmailReviewItem } from '../mail/gmail-read';
import { GmailTokenError } from '../mail/gmail-token';
import type { StoredReviewRow } from '../mail/gmail-review-store';
import { GmailDailyError, runGmailDaily, type GmailDailyDeps } from './gmail-daily-job';

const NOW = new Date('2026-12-20T08:00:00.000Z');
const CREDENTIAL = { provider: 'gmail' as const, refreshToken: 'refresh-token-secret', clientId: 'desktop-client', connectedAt: '2026-10-24T08:00:00.000Z' };

const item = (gmailId: string, kind: GmailReviewItem['review']['kind']): GmailReviewItem => ({
  gmailId,
  mail: { from: { name: 'Private Name', address: 'private@example.com', domain: 'example.com' }, subject: 'Private subject line', date: new Date('2026-12-19T10:00:00.000Z'), messageId: '<private@example.com>', text: 'Private body text', links: [] },
  review: { kind, confidence: 'high', reasons: ['job-alert-language'] },
});

function deps(over: Partial<GmailDailyDeps> = {}): { deps: GmailDailyDeps; calls: { read: number; save: number; prune: number; saved: StoredReviewRow[][] } } {
  const calls = { read: 0, save: 0, prune: 0, saved: [] as StoredReviewRow[][] };
  const base: GmailDailyDeps = {
    settings: async () => ({ clientId: 'desktop-client', query: 'from:(jobs@example.com)', maxMessages: 25, dailyEnabled: true, manualScanOkAt: null }),
    credential: async () => CREDENTIAL,
    clientSecret: async () => 'client-secret-secret',
    instanceId: async () => 'install-a',
    accessToken: async () => 'access-token-secret',
    read: async () => { calls.read += 1; return [item('gmail-id-1', 'job_alert'), item('gmail-id-2', 'rejection')]; },
    save: async (rows) => { calls.save += 1; calls.saved.push([...rows]); return rows.length; },
    prune: async () => { calls.prune += 1; return 0; },
  };
  return { deps: { ...base, ...over }, calls };
}

describe('runGmailDaily', () => {
  it('keeps metadata for each message and reports counts only', async () => {
    const { deps: d, calls } = deps();
    const result = await runGmailDaily({ now: NOW, windowDays: 2 }, d);
    assert.deepEqual(result, { stats: { outcome: 'ok', gmailMessages: 2, gmailAdded: 2 } });
    assert.equal(calls.save, 1);
    assert.equal(calls.prune, 1);
  });

  it('stores no subject, sender, body, link, or raw Gmail id', async () => {
    const { deps: d, calls } = deps();
    await runGmailDaily({ now: NOW, windowDays: 2 }, d);
    const serialised = JSON.stringify(calls.saved);
    for (const secret of ['Private subject line', 'Private Name', 'private@example.com', 'Private body text', 'gmail-id-1', 'gmail-id-2', 'private-message-id']) {
      assert.ok(!serialised.includes(secret), `stored ${secret}`);
    }
    for (const row of calls.saved.flat()) {
      assert.deepEqual(Object.keys(row).sort(), ['confidence', 'kind', 'msgKey', 'receivedAt']);
    }
  });

  it('gives the same message the same key on a second scan, so it is not added twice', async () => {
    const first = deps();
    const second = deps();
    await runGmailDaily({ now: NOW, windowDays: 2 }, first.deps);
    await runGmailDaily({ now: NOW, windowDays: 2 }, second.deps);
    assert.deepEqual(first.calls.saved, second.calls.saved);
  });

  it('does not read Gmail when there are no credentials', async () => {
    const { deps: d, calls } = deps({ credential: async () => null });
    await assert.rejects(runGmailDaily({ now: NOW, windowDays: 2 }, d), (error: unknown) => error instanceof GmailDailyError && error.message === 'not-connected');
    assert.equal(calls.read, 0);
    assert.equal(calls.save, 0);
  });

  it('keeps earlier results when Gmail quota fails, and writes nothing', async () => {
    const { deps: d, calls } = deps({ read: async () => { throw new GmailReadError('quota'); } });
    await assert.rejects(runGmailDaily({ now: NOW, windowDays: 2 }, d), (error: unknown) => error instanceof GmailDailyError && error.message === 'quota');
    assert.equal(calls.save, 0);
    assert.equal(calls.prune, 0);
  });

  it('keeps earlier results when the OAuth token is rejected, and writes nothing', async () => {
    const { deps: d, calls } = deps({ accessToken: async () => { throw new GmailTokenError('token_rejected'); } });
    await assert.rejects(runGmailDaily({ now: NOW, windowDays: 2 }, d), (error: unknown) => error instanceof GmailDailyError && error.message === 'token_rejected');
    assert.equal(calls.read, 0);
    assert.equal(calls.save, 0);
  });

  it('reports an unexpected failure by a fixed word, never the vendor text', async () => {
    const { deps: d } = deps({ read: async () => { throw new Error('raw vendor text with a private subject'); } });
    await assert.rejects(runGmailDaily({ now: NOW, windowDays: 2 }, d), (error: unknown) => error instanceof GmailDailyError && error.message === 'unexpected');
  });

  it('does not prune when the store fails, so older rows survive a write failure', async () => {
    const { deps: d, calls } = deps({ save: async () => { throw new Error('connection refused to postgres://user:pw@host'); } });
    await assert.rejects(runGmailDaily({ now: NOW, windowDays: 2 }, d), (error: unknown) => error instanceof GmailDailyError && error.message === 'store');
    assert.equal(calls.prune, 0);
  });

  it('reads with the window it was given, bounded by the saved query', async () => {
    let seen = '';
    const { deps: d } = deps({ read: async (_token, _settings, query) => { seen = query; return []; } });
    await runGmailDaily({ now: NOW, windowDays: 7 }, d);
    assert.equal(seen, '(from:(jobs@example.com)) newer_than:7d');
  });
});
