import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from '../scripts/smoke-guard';
import { protectCursor, GMAIL_IMPORT_POLICY_VERSION } from './gmail-import-policy';

/*
 * Gmail automatic import, Phase 2, on a disposable Postgres:
 *   SMOKE_DISPOSABLE_DATABASE=1 GMAIL_IMPORT_TEST_DATABASE_URL=postgresql://…/scratch
 * It never touches Gmail, the Keychain or AI. The clock is fixed. Without both variables the suite is skipped.
 */

const TEST_URL = process.env.GMAIL_IMPORT_TEST_DATABASE_URL;
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const HOUR = 3_600_000;
const NOW = new Date('2026-12-21T12:00:00.000Z');
const SENDER = 'jobs@example-private.test';
const LIMITS = { maxMessages: 25, maxCandidates: 25, maxImported: 10 };

type Db = typeof import('../db');
type Store = typeof import('./gmail-import-store');

describe('Gmail automatic import store on a disposable Postgres', { skip: ENABLED ? false : 'set GMAIL_IMPORT_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let store: Store;

  before(async () => {
    assertDisposableDatabase({ explicitUrl: TEST_URL, usesBuiltIn: false, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE });
    process.env.DATABASE_URL = TEST_URL;
    // Loaded after DATABASE_URL is set, so the config reads this database and no other.
    db = require('../db') as Db;
    store = require('./gmail-import-store') as Store;
  });

  const reset = async () => {
    await db.prisma.gmailImportRun.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
    await db.prisma.event.deleteMany({ where: { action: { in: ['gmail.import.consent', 'gmail.import.revoke'] } } });
  };
  const runs = () => db.prisma.gmailImportRun.findMany({ orderBy: { id: 'asc' } });
  const jobCounts = async () => ({
    jobs: await db.prisma.job.count(),
    packs: await db.prisma.applicationPack.count(),
    stages: await db.prisma.jobStageEvent.count(),
  });
  const approve = async () => {
    await store.setImportAllowlist({ senders: [SENDER], domains: [] });
    const granted = await store.grantImportConsent({ now: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS });
    assert.deepEqual(granted, { ok: true });
  };
  const begin = (now: Date, flag = true) => store.beginImportRun({ now, connected: true, query: 'from:jobs', flag });
  const startedRun = async (now: Date) => {
    const result = await begin(now);
    assert.equal(result.started, true);
    return result.started ? result : (() => { throw new Error('not started'); })();
  };

  before(async () => { await reset(); });
  after(async () => {
    await reset();
    await db.prisma.$disconnect();
  });

  it('an allowlist over the cap is refused and nothing is written', async () => {
    await reset();
    await approve();
    const before = await store.importSummary();
    const many = Array.from({ length: 101 }, (_, i) => `u${i}@example-private.test`);
    const result = await store.setImportAllowlist({ senders: many, domains: [] });
    assert.deepEqual(result, { ok: false, reason: 'too-many' });
    const after = await store.importSummary();
    assert.deepEqual(after.allowlist, before.allowlist, 'the stored allowlist is unchanged');
    assert.equal(after.malformed, false, 'the stored value still reads back');
    assert.equal(after.consent, 'valid');
  });

  it('a stored cursor later than the clock refuses the run, and no run row is written', async () => {
    await reset();
    await approve();
    const { getInstanceId } = require('../settings') as typeof import('../settings');
    const instanceId = await getInstanceId();
    const ahead = new Date(NOW.getTime() + 2 * HOUR);
    await db.prisma.gmailImportRun.create({
      data: { status: 'SUCCEEDED', policyVersion: GMAIL_IMPORT_POLICY_VERSION, startedAt: NOW, completedAt: NOW, windowEnd: ahead, cursorAfter: protectCursor(instanceId, GMAIL_IMPORT_POLICY_VERSION, ahead) },
    });
    assert.deepEqual(await begin(NOW), { started: false, reason: 'clock-behind' });
    assert.equal((await runs()).length, 1, 'no run was started');
    assert.equal((await runs())[0]!.cursorAfter !== null, true, 'the cursor did not move');
  });

  it('the flag off: no run row is created, even with consent, allowlist and a cursor', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    assert.equal(await store.finishImportRunSuccess({ runId: first.runId, counts: { messages: 2 }, now: NOW }), true);
    const before = await jobCounts();
    const result = await store.beginImportRun({ now: new Date(NOW.getTime() + 3 * HOUR), connected: true, query: 'from:jobs', flag: false });
    assert.deepEqual(result, { started: false, reason: 'flag-off' });
    assert.equal((await runs()).length, 1, 'no second run row');
    assert.deepEqual(await jobCounts(), before, 'no job, application pack or stage event was created');
  });

  it('a legacy install with no stored setting cannot start a run, even with the flag on', async () => {
    await reset();
    const result = await begin(NOW);
    assert.deepEqual(result, { started: false, reason: 'missing' });
    assert.equal((await store.importSummary()).consent, 'none');
  });

  it('a malformed stored setting reads as never consented, and the summary says so', async () => {
    await reset();
    await db.prisma.appSettings.upsert({ where: { id: 1 }, update: { gmailImport: { consent: 'yes' } }, create: { id: 1, gmailImport: { consent: 'yes' } } });
    assert.deepEqual(await begin(NOW), { started: false, reason: 'missing' });
    const summary = await store.importSummary();
    assert.equal(summary.malformed, true);
    assert.equal(summary.consent, 'none');
  });

  it('consent needs an allowlist, a valid time zone and valid limits', async () => {
    await reset();
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS }), { ok: false, reason: 'no-allowlist' });
    await store.setImportAllowlist({ senders: [SENDER], domains: [] });
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'Mars/Olympus', firstRunLookbackHours: 24, limits: LIMITS }), { ok: false, reason: 'bad-timezone' });
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'UTC', firstRunLookbackHours: 24, limits: { ...LIMITS, maxMessages: 999 } }), { ok: false, reason: 'bad-limits' });
  });

  it('consent with the flag on still refuses an unconnected account and a blank query', async () => {
    await reset();
    await approve();
    assert.deepEqual(await store.beginImportRun({ now: NOW, connected: false, query: 'from:jobs', flag: true }), { started: false, reason: 'not-connected' });
    assert.deepEqual(await store.beginImportRun({ now: NOW, connected: true, query: '  ', flag: true }), { started: false, reason: 'no-query' });
  });

  it('the first run uses the 24-hour lookback; the next starts from the last success, less the overlap', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    assert.equal(first.window.firstRun, true);
    assert.equal(NOW.getTime() - first.window.start.getTime(), 24 * HOUR);
    assert.equal(await store.finishImportRunSuccess({ runId: first.runId, counts: { messages: 3, candidates: 1 }, now: NOW }), true);

    const later = new Date(NOW.getTime() + 2 * HOUR);
    const second = await startedRun(later);
    assert.equal(second.window.firstRun, false);
    assert.equal(second.window.start.getTime(), NOW.getTime() - 60 * 60_000);
    assert.equal(second.window.end.getTime(), later.getTime());
  });

  it('a failed run does not move the cursor: the next run starts from the first-run lookback again', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    assert.equal(await store.finishImportRunFailure({ runId: first.runId, category: 'gmail-unavailable', now: NOW }), true);
    const next = await startedRun(new Date(NOW.getTime() + 3 * HOUR));
    assert.equal(next.window.firstRun, true);
  });

  it('a partial failure records its counts and does not move the cursor', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    const partial = { messages: 10, candidates: 4, imported: 2, review: 1, failed: 1 };
    assert.equal(await store.finishImportRunFailure({ runId: first.runId, category: 'quota', counts: partial, now: NOW }), true);
    const row = await db.prisma.gmailImportRun.findUniqueOrThrow({ where: { id: first.runId } });
    assert.equal(row.status, 'FAILED');
    assert.equal(row.failureCategory, 'quota');
    assert.equal(row.cursorAfter, null);
    assert.deepEqual(row.counts, { messages: 10, candidates: 4, imported: 2, review: 1, rejected: 0, duplicate: 0, failed: 1 });
    assert.equal((await startedRun(new Date(NOW.getTime() + 3 * HOUR))).window.firstRun, true);
  });

  it('a success is recorded only once, and an unknown failure category is refused', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    assert.equal(await store.finishImportRunSuccess({ runId: first.runId, counts: {}, now: NOW }), true);
    assert.equal(await store.finishImportRunSuccess({ runId: first.runId, counts: {}, now: NOW }), false);
    await assert.rejects(store.finishImportRunFailure({ runId: first.runId, category: 'vendor text with a subject', now: NOW }));
  });

  it('a second start while a run is active is refused, and a start after the first finishes is allowed', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    assert.deepEqual(await begin(new Date(NOW.getTime() + 60_000)), { started: false, reason: 'already-running' });
    await store.finishImportRunSuccess({ runId: first.runId, counts: {}, now: NOW });
    assert.equal((await begin(new Date(NOW.getTime() + 2 * HOUR))).started, true);
  });

  it('two simultaneous starts: exactly one succeeds', async () => {
    await reset();
    await approve();
    const results = await Promise.all([begin(NOW), begin(NOW), begin(NOW)]);
    assert.equal(results.filter((r) => r.started).length, 1);
    assert.equal((await runs()).length, 1);
  });

  it('a run left RUNNING by a stopped process is failed as stale and does not block forever', async () => {
    await reset();
    await approve();
    const old = await db.prisma.gmailImportRun.create({ data: { status: 'RUNNING', policyVersion: 'gmail-import-v1', startedAt: new Date(NOW.getTime() - 2 * HOUR) } });
    const next = await startedRun(NOW);
    assert.notEqual(next.runId, old.id);
    const stale = await db.prisma.gmailImportRun.findUniqueOrThrow({ where: { id: old.id } });
    assert.equal(stale.status, 'FAILED');
    assert.equal(stale.failureCategory, 'stale');
  });

  it('a finish after a revoke is refused, and the cursor stays cleared', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    await store.revokeImportConsent(NOW);
    assert.equal(await store.finishImportRunSuccess({ runId: first.runId, counts: { messages: 1 }, now: NOW }), false);
    const row = await db.prisma.gmailImportRun.findUniqueOrThrow({ where: { id: first.runId } });
    assert.equal(row.status, 'CANCELLED');
    assert.equal(row.cursorAfter, null);
  });

  it('revoke stops future runs and keeps the allowlist; the cursors are cleared', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    await store.finishImportRunSuccess({ runId: first.runId, counts: {}, now: NOW });
    await store.revokeImportConsent(new Date(NOW.getTime() + HOUR));
    assert.deepEqual(await begin(new Date(NOW.getTime() + 2 * HOUR)), { started: false, reason: 'missing' });
    const summary = await store.importSummary();
    assert.equal(summary.allowlist.senders, 1, 'the allowlist is kept for a later consent');
    assert.equal((await db.prisma.gmailImportRun.count({ where: { cursorAfter: { not: null } } })), 0);
  });

  it('reset clears consent, allowlist and cursors, and keeps the run counts until retention', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    await store.finishImportRunSuccess({ runId: first.runId, counts: { messages: 2 }, now: NOW });
    await store.resetGmailImportState(new Date(NOW.getTime() + HOUR));
    const summary = await store.importSummary();
    assert.equal(summary.consent, 'none');
    assert.deepEqual(summary.allowlist, { senders: 0, domains: 0 });
    assert.equal(summary.runsKept, 1);
    assert.equal((await db.prisma.gmailImportRun.count({ where: { cursorAfter: { not: null } } })), 0);
  });

  it('widening the allowlist to a domain makes the consent stale: the run waits for a new consent', async () => {
    await reset();
    await approve();
    await store.setImportAllowlist({ senders: [SENDER], domains: ['example-private.test'] });
    assert.deepEqual(await begin(NOW), { started: false, reason: 'scope-changed' });
  });

  it('a consent given under another policy version refuses the run', async () => {
    await reset();
    await approve();
    const settings = await db.prisma.appSettings.findUniqueOrThrow({ where: { id: 1 }, select: { gmailImport: true } });
    const old = settings.gmailImport as { consent: { policyVersion: string } };
    old.consent.policyVersion = 'gmail-import-v0';
    await db.prisma.appSettings.update({ where: { id: 1 }, data: { gmailImport: old as never } });
    assert.deepEqual(await begin(NOW), { started: false, reason: 'stale-policy' });
  });

  it('stored counts keep only the known keys; no address, subject or Gmail id is stored in any run row', async () => {
    await reset();
    await approve();
    const first = await startedRun(NOW);
    await store.finishImportRunSuccess({ runId: first.runId, counts: { messages: 5, subject: 'private subject', sender: SENDER } as never, now: NOW });
    const rows = JSON.stringify(await runs());
    assert.equal(rows.includes('private subject'), false);
    assert.equal(rows.includes('example-private.test'), false);
    assert.equal(rows.includes('@'), false);
    const counts = (await runs())[0]!.counts as Record<string, unknown>;
    assert.deepEqual(Object.keys(counts).sort(), ['candidates', 'duplicate', 'failed', 'imported', 'messages', 'rejected', 'review']);
  });

  it('the summary shows counts and states, never an allowlist value', async () => {
    await reset();
    await approve();
    const text = JSON.stringify(await store.importSummary());
    assert.equal(text.includes('example-private.test'), false);
    assert.equal(text.includes(SENDER), false);
    assert.deepEqual((await store.importSummary()).allowlist, { senders: 1, domains: 0 });
  });

  it('retention keeps the latest successful run with its cursor, removes older finished runs, and never a running one', async () => {
    await reset();
    const day = 86_400_000;
    const old = (days: number) => new Date(NOW.getTime() - days * day);
    await db.prisma.gmailImportRun.createMany({
      data: [
        { status: 'SUCCEEDED', policyVersion: 'gmail-import-v1', startedAt: old(61), completedAt: old(61), cursorAfter: 'x' },
        { status: 'SUCCEEDED', policyVersion: 'gmail-import-v1', startedAt: old(60), completedAt: old(60), cursorAfter: 'y' },
        { status: 'FAILED', policyVersion: 'gmail-import-v1', startedAt: old(59), completedAt: old(59) },
        { status: 'RUNNING', policyVersion: 'gmail-import-v1', startedAt: old(90) },
      ],
    });
    const removed = await store.pruneImportRuns(NOW);
    assert.equal(removed, 2, 'the older success and the old failure are removed');
    const left = await runs();
    assert.equal(left.some((r) => r.status === 'RUNNING'), true, 'a running row is never pruned');
    assert.equal(left.some((r) => r.cursorAfter === 'y'), true, 'the latest success keeps its cursor');
    assert.equal(left.some((r) => r.cursorAfter === 'x'), false);
  });

  it('a run that named jobs it created survives retention, so undo can still find them', async () => {
    await reset();
    const old = new Date(NOW.getTime() - 61 * 86_400_000);
    const created = await db.prisma.gmailImportRun.create({
      data: { status: 'SUCCEEDED', policyVersion: 'gmail-import-v1', startedAt: old, completedAt: old, createdJobIds: [999_999] },
    });
    const removed = await store.pruneImportRuns(NOW);
    assert.equal(removed, 0, 'a run with jobs is provenance and is kept');
    assert.ok(await db.prisma.gmailImportRun.findUnique({ where: { id: created.id } }));
  });

  const syntheticCompany = async () => {
    return db.prisma.company.create({ data: { name: 'Synthetic undo company', atsType: 'GREENHOUSE', atsToken: `synthetic-undo-${Date.now()}-${Math.random()}` } });
  };
  const syntheticJob = (companyId: number, externalId: string, extra: Record<string, unknown> = {}) =>
    db.prisma.job.create({
      data: {
        companyId,
        externalId,
        title: 'Synthetic role',
        url: `https://example-ats.test/jobs/${externalId}`,
        location: '',
        description: 'Synthetic description for the undo test.',
        postedAt: NOW,
        status: 'NEW',
        techMatch: [],
        redFlags: [],
        ...extra,
      },
    });

  it('undo removes an untouched job of the run, keeps a changed one, and keeps the cursor', async () => {
    await reset();
    await approve();
    const company = await syntheticCompany();
    const clean = await syntheticJob(company.id, 'eml:synthetic-clean');
    const changed = await syntheticJob(company.id, 'eml:synthetic-changed', { applicationNotes: 'a note the person wrote' });
    const run = await db.prisma.gmailImportRun.create({
      data: {
        status: 'SUCCEEDED',
        policyVersion: 'gmail-import-v1',
        startedAt: NOW,
        completedAt: NOW,
        windowEnd: NOW,
        cursorAfter: protectCursor('test-instance', GMAIL_IMPORT_POLICY_VERSION, NOW),
        createdJobIds: [clean.id, changed.id],
      },
    });
    const first = await store.undoImportRun(run.id);
    assert.deepEqual(first, { ok: true, removed: 1, kept: 1 });
    assert.equal(await db.prisma.job.findUnique({ where: { id: clean.id } }), null, 'the untouched job is removed');
    assert.ok(await db.prisma.job.findUnique({ where: { id: changed.id } }), 'the changed job is kept');
    const after = await db.prisma.gmailImportRun.findUnique({ where: { id: run.id } });
    assert.equal(after?.status, 'SUCCEEDED', 'the run keeps its status, so the cursor is not rewound');
    assert.equal(after?.cursorAfter !== null, true, 'the cursor is kept');
    assert.deepEqual(after?.createdJobIds, [changed.id], 'only the kept job stays on the run');
    const second = await store.undoImportRun(run.id);
    assert.deepEqual(second, { ok: true, removed: 0, kept: 1 }, 'a second undo removes nothing more');
    await db.prisma.job.deleteMany({ where: { companyId: company.id } });
    await db.prisma.company.delete({ where: { id: company.id } });
  });

  it('undo refuses a run that is missing or never created a job, and a running one', async () => {
    await reset();
    const none = await db.prisma.gmailImportRun.create({ data: { status: 'SUCCEEDED', policyVersion: 'gmail-import-v1', startedAt: NOW } });
    assert.deepEqual(await store.undoImportRun(none.id), { ok: false, reason: 'nothing-to-undo' });
    assert.deepEqual(await store.undoImportRun(987_654_321), { ok: false, reason: 'not-found' });
    const running = await db.prisma.gmailImportRun.create({ data: { status: 'RUNNING', policyVersion: 'gmail-import-v1', startedAt: NOW, createdJobIds: [1] } });
    assert.deepEqual(await store.undoImportRun(running.id), { ok: false, reason: 'nothing-to-undo' });
  });

  it('consent and revoke are audited with an outcome only', async () => {
    await reset();
    await approve();
    await store.revokeImportConsent(NOW);
    const events = await db.prisma.event.findMany({ where: { action: { in: ['gmail.import.consent', 'gmail.import.revoke'] } }, orderBy: { id: 'asc' } });
    assert.deepEqual(events.map((e) => e.action), ['gmail.import.consent', 'gmail.import.revoke']);
    assert.equal(JSON.stringify(events, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)).includes(SENDER), false);
    assert.deepEqual(events.map((e) => (e.details as { outcome?: string }).outcome), ['granted', 'revoked']);
  });
});
