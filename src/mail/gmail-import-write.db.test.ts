import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from '../scripts/smoke-guard';
import type { WritableJob } from './gmail-import-plan';

/*
 * Phase 3 write path on a disposable Postgres:
 *   SMOKE_DISPOSABLE_DATABASE=1 GMAIL_IMPORT_TEST_DATABASE_URL=postgresql://…/scratch
 * Synthetic employers and postings only. No Gmail, no Keychain, no AI, no live database.
 * Without both variables the suite is skipped.
 */

const TEST_URL = process.env.GMAIL_IMPORT_TEST_DATABASE_URL;
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const HOUR = 3_600_000;
const NOW = new Date('2026-12-22T09:00:00.000Z');
const SENDER = 'alerts@example-alerts.test';
const LIMITS = { maxMessages: 25, maxCandidates: 25, maxImported: 10 };
const EMPLOYERS = ['Synthetic Works Ltd', 'חברה סינתטית אחת', 'חברה סינתטית שתיים'];

type Db = typeof import('../db');
type Store = typeof import('./gmail-import-store');
type Write = typeof import('./gmail-import-write');

const row = (n: number, companyName = 'Synthetic Works Ltd', extra: Partial<WritableJob> = {}): WritableJob => ({
  externalId: `eml:synthetic-${n}`,
  url: `https://boards.example-ats.test/jobs/${n}`,
  title: `Synthetic Engineer ${n}`,
  description: `Synthetic Engineer ${n}\n\nSynthetic posting text for test ${n}.`,
  location: '',
  companyName,
  provider: 'other',
  postedAt: new Date('2026-12-21T09:00:00.000Z'),
  postedAtKnown: false,
  messageIndex: 0,
  atsTenant: null,
  ...extra,
});

describe('Gmail automatic import write path on a disposable Postgres', { skip: ENABLED ? false : 'set GMAIL_IMPORT_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let store: Store;
  let write: Write;

  before(async () => {
    assertDisposableDatabase({ explicitUrl: TEST_URL, usesBuiltIn: false, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE });
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    store = require('./gmail-import-store') as Store;
    write = require('./gmail-import-write') as Write;
  });

  const clear = async () => {
    await db.prisma.gmailImportedJob.deleteMany({});
    await db.prisma.gmailImportRun.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
    await db.prisma.job.deleteMany({ where: { company: { OR: [{ name: { in: EMPLOYERS } }, { atsToken: { startsWith: 'synthetic-' } }] } } });
    await db.prisma.company.deleteMany({ where: { OR: [{ name: { in: EMPLOYERS } }, { atsToken: { startsWith: 'synthetic-' } }] } });
  };
  const reset = async () => {
    await clear();
    // The write path only writes to employers that already exist: the test stores them first.
    await db.prisma.company.createMany({
      data: [
        { name: 'Synthetic Works Ltd', atsType: 'MANUAL', atsToken: 'synthetic-works-stored', active: false },
        { name: EMPLOYERS[1]!, atsType: 'MANUAL', atsToken: 'synthetic-employer-one', active: false },
        { name: EMPLOYERS[2]!, atsType: 'MANUAL', atsToken: 'synthetic-employer-two', active: false },
      ],
    });
  };
  const companyCount = () => db.prisma.company.count({ where: { OR: [{ name: { in: EMPLOYERS } }, { atsToken: { startsWith: 'synthetic-' } }] } });
  const approve = async () => {
    await store.setImportAllowlist({ senders: [SENDER], domains: [] });
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS }), { ok: true });
  };
  const begin = async (now: Date) => {
    const result = await store.beginImportRun({ now, connected: true, query: 'from:jobs', flag: true });
    assert.equal(result.started, true);
    if (!result.started) throw new Error('run did not start');
    return result.runId;
  };
  const jobs = () => db.prisma.job.findMany({ where: { company: { name: { in: EMPLOYERS } } }, include: { company: true }, orderBy: { id: 'asc' } });
  const complete = (runId: number, rows: WritableJob[], complete = true) =>
    write.commitImportRun({ runId, rows, counts: { messages: 1, candidates: rows.length, imported: rows.length }, complete, now: NOW });

  before(async () => { await reset(); });
  after(async () => {
    await clear();
    await db.prisma.$disconnect();
  });

  it('a complete run writes its postings as NEW jobs under the named employer, with provenance, and completes the run', async () => {
    await reset();
    await approve();
    const runId = await begin(NOW);
    const result = await complete(runId, [row(1), row(2)]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 2);
    const stored = await jobs();
    assert.equal(stored.length, 2);
    for (const job of stored) {
      assert.equal(job.status, 'NEW', 'imports are NEW, never applied');
      assert.equal(job.company.name, 'Synthetic Works Ltd', 'the employer is the one the posting names');
      assert.equal(job.company.atsType, 'MANUAL');
      assert.equal(job.company.active, false);
      assert.equal(job.employerKey, 'synthetic works', 'employerKey is derived from the employer');
      assert.equal(job.appliedAt, null);
      assert.equal(job.postedAtKnown, false);
    }
    const provenance = await db.prisma.gmailImportedJob.findMany({ where: { runId } });
    assert.equal(provenance.length, 2);
    assert.deepEqual([...new Set(provenance.map((p) => p.ingestion))], ['gmail']);
    const run = await db.prisma.gmailImportRun.findUnique({ where: { id: runId } });
    assert.equal(run?.status, 'SUCCEEDED');
    assert.equal(run?.cursorAfter !== null, true, 'the cursor advances on success');
    assert.deepEqual([...(run?.createdJobIds ?? [])].sort(), stored.map((j) => j.id).sort());
  });

  it('an incomplete window writes nothing and leaves the cursor where it was', async () => {
    await reset();
    await approve();
    const runId = await begin(NOW);
    const result = await complete(runId, [row(3)], false);
    assert.deepEqual(result, { ok: false, reason: 'incomplete' });
    assert.equal((await jobs()).length, 0);
    const run = await db.prisma.gmailImportRun.findUnique({ where: { id: runId } });
    assert.equal(run?.status, 'RUNNING');
    assert.equal(run?.cursorAfter, null);
  });

  it('a failure in the middle rolls back every row, and the run can be marked failed without moving the cursor', async () => {
    await reset();
    await approve();
    const runId = await begin(NOW);
    // A NUL character cannot be stored in Postgres text: the second row fails after the first was written.
    const result = await complete(runId, [row(4), row(5, 'Synthetic Works Ltd', { description: 'bad\u0000text' })]);
    assert.deepEqual(result, { ok: false, reason: 'write-failed' });
    assert.equal((await jobs()).length, 0, 'the first row was rolled back with the second');
    assert.equal(await db.prisma.gmailImportedJob.count(), 0, 'no provenance row was left behind');
    const stillRunning = await db.prisma.gmailImportRun.findUnique({ where: { id: runId } });
    assert.equal(stillRunning?.status, 'RUNNING');
    assert.equal(stillRunning?.cursorAfter, null);
    const failed = await store.finishImportRunFailure({ runId, category: 'store', now: NOW });
    assert.equal(failed, true);
    const after = await db.prisma.gmailImportRun.findUnique({ where: { id: runId } });
    assert.equal(after?.status, 'FAILED');
    assert.equal(after?.cursorAfter, null);
  });

  it('a posting already stored under the same canonical link is counted, not written again', async () => {
    await reset();
    await approve();
    const first = await begin(NOW);
    assert.equal((await complete(first, [row(6)])).ok, true);
    const second = await begin(new Date(NOW.getTime() + 24 * HOUR));
    const result = await write.commitImportRun({
      runId: second,
      rows: [row(6, 'Synthetic Works Ltd', { url: 'https://boards.example-ats.test/jobs/6?utm_source=mail' }), row(7)],
      counts: { messages: 1, candidates: 2 },
      complete: true,
      now: NOW,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 1);
    assert.equal(result.duplicate, 1);
    assert.equal((await jobs()).length, 2);
  });

  it('two commits of the same run at once: one writes, the other is refused, and no posting is written twice', async () => {
    await reset();
    await approve();
    const runId = await begin(NOW);
    const rows = [row(8), row(9)];
    const [a, b] = await Promise.all([complete(runId, rows), complete(runId, rows)]);
    const outcomes = [a, b].map((r) => (r.ok ? 'ok' : r.reason)).sort();
    assert.deepEqual(outcomes, ['ok', 'run-not-running']);
    assert.equal((await jobs()).length, 2);
  });

  it('different employer names never share a company, including names with no Latin letters', async () => {
    await reset();
    await approve();
    const runId = await begin(NOW);
    const result = await complete(runId, [row(10, EMPLOYERS[1]), row(11, EMPLOYERS[2])]);
    assert.equal(result.ok, true);
    const stored = await jobs();
    assert.equal(stored.length, 2);
    assert.notEqual(stored[0]!.companyId, stored[1]!.companyId);
    assert.equal(stored[0]!.company.name, EMPLOYERS[1]);
    assert.equal(stored[1]!.company.name, EMPLOYERS[2]);
  });

  it('undo after a commit removes the untouched jobs, keeps the one the person changed, and leaves the cursor', async () => {
    await reset();
    await approve();
    const runId = await begin(NOW);
    assert.equal((await complete(runId, [row(12), row(13)])).ok, true);
    const [untouched, edited] = await jobs();
    await db.prisma.job.update({ where: { id: edited!.id }, data: { applicationNotes: 'a note the person wrote' } });
    const undone = await store.undoImportRun(runId);
    assert.deepEqual(undone, { ok: true, removed: 1, kept: 1 });
    assert.equal(await db.prisma.job.findUnique({ where: { id: untouched!.id } }), null);
    assert.ok(await db.prisma.job.findUnique({ where: { id: edited!.id } }), 'the edited job is kept');
    assert.equal(await db.prisma.gmailImportedJob.count({ where: { jobId: untouched!.id } }), 0, 'its provenance went with it');
    const run = await db.prisma.gmailImportRun.findUnique({ where: { id: runId } });
    assert.equal(run?.status, 'SUCCEEDED');
    assert.equal(run?.cursorAfter !== null, true);
  });

  it('a posting whose employer is not stored is not written, and no company is created for it', async () => {
    await reset();
    await approve();
    const before = await companyCount();
    const runId = await begin(NOW);
    const result = await complete(runId, [row(20, 'Synthetic Unknown Startup Ltd')]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 0);
    assert.equal(result.unresolved, 1);
    assert.equal((await jobs()).length, 0);
    assert.equal(await companyCount(), before, 'no company was created');
  });

  it('two stored companies with the same name make the employer ambiguous: nothing is written', async () => {
    await reset();
    await approve();
    await db.prisma.company.create({ data: { name: 'Synthetic Works Ltd', atsType: 'LEVER', atsToken: 'synthetic-works-second', active: false } });
    const runId = await begin(NOW);
    const result = await complete(runId, [row(21)]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 0);
    assert.equal(result.unresolved, 1);
  });

  it('an ATS tenant named by the link is used only when that stored company has the same employer name', async () => {
    await reset();
    await approve();
    await db.prisma.company.create({ data: { name: 'Synthetic Works Ltd', atsType: 'GREENHOUSE', atsToken: 'synthetic-tenant', active: false } });
    const runId = await begin(NOW);
    // Two stored companies now carry this name, so the name alone is ambiguous; the tenant decides.
    const result = await complete(runId, [row(22, 'Synthetic Works Ltd', { atsTenant: { atsType: 'GREENHOUSE', atsToken: 'synthetic-tenant' } })]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 1, 'the proven tenant resolves the employer');
    const job = (await jobs())[0]!;
    assert.equal(job.company.atsToken, 'synthetic-tenant');
  });

  it('an ATS tenant whose stored company has another name is a conflict: nothing is written', async () => {
    await reset();
    await approve();
    await db.prisma.company.create({ data: { name: 'Synthetic Other Name Co', atsType: 'GREENHOUSE', atsToken: 'synthetic-conflict', active: false } });
    const runId = await begin(NOW);
    const result = await complete(runId, [row(23, 'Synthetic Works Ltd', { atsTenant: { atsType: 'GREENHOUSE', atsToken: 'synthetic-conflict' } })]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 0);
    assert.equal(result.unresolved, 1);
  });

  it('undo removes only the run\'s own jobs and never the company they were written under', async () => {
    await reset();
    await approve();
    const before = await companyCount();
    const runId = await begin(NOW);
    assert.equal((await complete(runId, [row(24)])).ok, true);
    assert.deepEqual(await store.undoImportRun(runId), { ok: true, removed: 1, kept: 0 });
    assert.equal((await jobs()).length, 0);
    assert.equal(await companyCount(), before, 'the company is still there after undo');
  });
});
