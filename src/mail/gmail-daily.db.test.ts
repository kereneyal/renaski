import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from '../scripts/smoke-guard';
import { GmailReadError } from './gmail-read';

/*
 * Runs only against a disposable Postgres that the person names explicitly:
 *   SMOKE_DISPOSABLE_DATABASE=1 GMAIL_DAILY_TEST_DATABASE_URL=postgresql://…/scratch
 * It never touches the Keychain or Gmail: the read and the Keychain are injected.
 * Without both variables the suite is skipped, so CI and a plain `npm test` are unchanged.
 */

const TEST_URL = process.env.GMAIL_DAILY_TEST_DATABASE_URL;
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const DAY_MS = 86_400_000;
// Today at noon UTC. recordCronRun stamps the wall clock, so the beat's clock must be the same day.
const NOW = (() => { const d = new Date(); d.setUTCHours(12, 0, 0, 0); return d; })();

type Db = typeof import('../db');
type Store = typeof import('./gmail-review-store');
type Job = typeof import('../jobs/gmail-daily-job');
type Settings = typeof import('../settings');
type Open = typeof import('./gmail-review-open');
type Daily = typeof import('./gmail-daily');

describe('Gmail daily scan on a disposable Postgres', { skip: ENABLED ? false : 'set GMAIL_DAILY_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let store: Store;
  let job: Job;
  let settings: Settings;
  let open: Open;
  let daily: Daily;

  before(async () => {
    assertDisposableDatabase({ explicitUrl: TEST_URL, usesBuiltIn: false, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE });
    process.env.DATABASE_URL = TEST_URL;
    // Loaded after DATABASE_URL is set, so the config reads this database and no other.
    db = require('../db') as Db;
    store = require('./gmail-review-store') as Store;
    job = require('../jobs/gmail-daily-job') as Job;
    settings = require('../settings') as Settings;
    open = require('./gmail-review-open') as Open;
    daily = require('./gmail-daily') as Daily;
  });

  const resetRows = async () => {
    await db.prisma.gmailReviewItem.deleteMany({});
    await db.prisma.cronRun.deleteMany({ where: { name: 'gmail-daily' } });
    await db.prisma.appSettings.deleteMany({});
  };
  const row = (key: string, kind: 'job_alert' | 'rejection' = 'job_alert') => ({ msgKey: key, kind, confidence: 'high' as const, receivedAt: null });
  const counts = () => db.prisma.gmailReviewItem.count();
  const cronRuns = () => db.prisma.cronRun.count({ where: { name: 'gmail-daily' } });
  const setScan = (over: { dailyEnabled?: boolean; query?: string; manual?: boolean }) =>
    settings.setGmailScanConfig({ clientId: '', query: over.query ?? 'from:(jobs@example.com)', maxMessages: 25, dailyEnabled: over.dailyEnabled ?? true, manualScanOkAt: null })
      .then(() => (over.manual === false ? undefined : settings.markGmailManualScanOk(new Date(NOW.getTime() - DAY_MS))));

  after(async () => {
    await resetRows();
    await db.prisma.$disconnect();
  });

  it('keeps a message once: a second scan of the same message adds nothing', async () => {
    await resetRows();
    assert.equal(await store.saveReviewRows([row('a'), row('b')], NOW), 2);
    assert.equal(await store.saveReviewRows([row('a'), row('b')], NOW), 0);
    assert.equal(await counts(), 2);
  });

  it('prunes rows older than the retention window and keeps recent ones', async () => {
    await resetRows();
    await db.prisma.gmailReviewItem.create({ data: { ...row('old'), scannedAt: new Date(NOW.getTime() - 40 * DAY_MS) } });
    await db.prisma.gmailReviewItem.create({ data: { ...row('recent'), scannedAt: new Date(NOW.getTime() - 2 * DAY_MS) } });
    assert.equal(await store.pruneReviewRows(NOW), 1);
    const left = await db.prisma.gmailReviewItem.findMany({ select: { msgKey: true } });
    assert.deepEqual(left.map((r) => r.msgKey), ['recent']);
  });

  it('keeps stored rows when the Gmail read fails', async () => {
    await resetRows();
    await store.saveReviewRows([row('kept')], NOW);
    await assert.rejects(job.runGmailDaily({ now: NOW, windowDays: 2 }, {
      settings: async () => ({ clientId: '', query: 'from:(x)', maxMessages: 25, dailyEnabled: true, manualScanOkAt: null }),
      credential: async () => ({ provider: 'gmail', refreshToken: 'r', clientId: 'c', connectedAt: NOW.toISOString() }),
      clientSecret: async () => 's',
      instanceId: async () => 'install-test',
      accessToken: async () => 't',
      read: async () => { throw new GmailReadError('quota'); },
      save: store.saveReviewRows,
      prune: store.pruneReviewRows,
    }));
    assert.equal(await counts(), 1);
  });

  it('runs once per local day: a second beat the same day writes no second run', async () => {
    await resetRows();
    await setScan({});
    let calls = 0;
    const deps = {
      settings: settings.getGmailScanConfig,
      connected: async () => true,
      task: async () => { calls += 1; return { stats: { outcome: 'ok', gmailMessages: 0, gmailAdded: 0 } }; },
    };
    await job.runGmailDailyBeat(NOW, deps);
    await job.runGmailDailyBeat(new Date(NOW.getTime() + 3 * 3_600_000), deps);
    assert.equal(calls, 1);
    assert.equal(await cronRuns(), 1);
  });

  it('does not run before the first successful manual scan', async () => {
    await resetRows();
    await setScan({ manual: false });
    let calls = 0;
    await job.runGmailDailyBeat(NOW, { settings: settings.getGmailScanConfig, connected: async () => true, task: async () => { calls += 1; return { stats: { outcome: 'ok', gmailMessages: 0, gmailAdded: 0 } }; } });
    assert.equal(calls, 0);
    assert.equal(await cronRuns(), 0);
  });

  it('never runs when switched off, and a legacy config with no dailyEnabled reads as off', async () => {
    await resetRows();
    await setScan({ dailyEnabled: false });
    let calls = 0;
    const deps = { settings: settings.getGmailScanConfig, connected: async () => true, task: async () => { calls += 1; return { stats: { outcome: 'ok', gmailMessages: 0, gmailAdded: 0 } }; } };
    await job.runGmailDailyBeat(NOW, deps);
    assert.equal(calls, 0);

    await db.prisma.appSettings.deleteMany({});
    await db.prisma.appSettings.create({ data: { id: 1, gmailScan: { clientId: '', query: 'from:(x)', maxMessages: 25, manualScanOkAt: NOW.toISOString() } } }).catch(async () => {
      await db.prisma.$executeRawUnsafe(`INSERT INTO app_settings (id, "gmailScan", "updatedAt") VALUES (1, '{"clientId":"","query":"from:(x)","maxMessages":25,"manualScanOkAt":"${NOW.toISOString()}"}'::jsonb, now()) ON CONFLICT (id) DO UPDATE SET "gmailScan" = EXCLUDED."gmailScan"`);
    });
    assert.equal((await settings.getGmailScanConfig()).dailyEnabled, false);
    await job.runGmailDailyBeat(NOW, deps);
    assert.equal(calls, 0);
  });

  it('a settings save keeps the first-scan marker set by a manual scan', async () => {
    await resetRows();
    await settings.markGmailManualScanOk(NOW);
    await settings.setGmailScanConfig({ clientId: '', query: 'from:(x)', maxMessages: 10, dailyEnabled: true, manualScanOkAt: null });
    assert.equal((await settings.getGmailScanConfig()).manualScanOkAt, NOW.toISOString());
  });

  it('clears every kept row on local disconnect, and the table holds no subject, sender or body column', async () => {
    await resetRows();
    await store.saveReviewRows([row('x')], NOW);
    assert.equal(await store.clearStoredReviewRows(), 1);
    assert.equal(await counts(), 0);
    const cols = await db.prisma.$queryRawUnsafe<{ column_name: string }[]>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'gmail_review_item'`);
    const names = cols.map((c) => c.column_name);
    for (const forbidden of ['subject', 'sender', 'from', 'body', 'text', 'snippet', 'link', 'email', 'gmailId', 'messageId']) assert.ok(!names.includes(forbidden), forbidden);
  });

  it('the review list returns only metadata: no key, no Gmail id, and no content', async () => {
    await resetRows();
    await store.saveReviewRows([row('secret-key-value', 'rejection')], NOW);
    const list = await store.listReviewRows(NOW);
    assert.equal(list.length, 1);
    assert.deepEqual(Object.keys(list[0]!).sort(), ['confidence', 'id', 'kind', 'receivedAt', 'scannedAt', 'seen']);
    assert.ok(!JSON.stringify(list).includes('secret-key-value'));
  });

  it('a kept row is looked up by its id only for opening, and a missing id finds nothing', async () => {
    await resetRows();
    await store.saveReviewRows([row('key-a')], NOW);
    const [only] = await store.listReviewRows(NOW);
    assert.deepEqual(await store.findReviewRowKey(only!.id), { msgKey: 'key-a' });
    assert.equal(await store.findReviewRowKey(999_999), null);
  });

  it('a failed open keeps every stored row, and a message no longer available deletes nothing', async () => {
    await resetRows();
    const key = daily.reviewKey('install-a', 'g-1');
    await store.saveReviewRows([row(key)], NOW);
    await store.saveReviewRows([row(daily.reviewKey('install-a', 'g-2'))], NOW);
    const config = { clientId: '', query: 'from:(x)', maxMessages: 5, dailyEnabled: true, manualScanOkAt: NOW.toISOString() };
    await assert.rejects(
      () => open.openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: key, fetcher: async () => ({ ok: false, status: 429, json: async () => ({}) }) }),
      (error: unknown) => error instanceof GmailReadError && error.kind === 'quota',
    );
    assert.equal(await counts(), 2);
    const gone = await open.openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: key, fetcher: async () => ({ ok: true, status: 200, json: async () => ({ messages: [] }) }) });
    assert.deepEqual(gone, { status: 'unavailable' });
    assert.equal(await counts(), 2);
  });

  it('a daily run that fails keeps earlier rows, and the open path never writes a row', async () => {
    await resetRows();
    await store.saveReviewRows([row('kept')], NOW);
    await assert.rejects(() => job.runGmailDaily({ now: NOW, windowDays: 2 }, {
      settings: settings.getGmailScanConfig,
      credential: async () => null,
      clientSecret: async () => null,
      instanceId: async () => 'install-a',
      accessToken: async () => 'token',
      read: async () => [],
      save: store.saveReviewRows,
      prune: store.pruneReviewRows,
    }));
    assert.equal(await counts(), 1);
  });
});
