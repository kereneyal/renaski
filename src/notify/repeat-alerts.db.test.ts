import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableTestDatabase, disposableRunUrl } from '../isolation/db-test';
import { newPrismaClient } from '../db-client';

/*
 * The digest, the no-answer reminder and the change watch run as the worker
 * runs them, on a disposable Postgres, day after day (ADR 1085). Telegram is
 * a stub that records each sendMessage body: nothing leaves this machine.
 *   SMOKE_DISPOSABLE_DATABASE=1 REPEAT_ALERTS_TEST_DATABASE_URL=postgresql://…/scratch
 * Without both variables the suite is skipped, so CI and a plain `npm test` are unchanged.
 * Each run reads its state back from the database, as after a restart: no
 * module keeps it between two runs.
 */

const TEST_URL = disposableRunUrl(process.env.REPEAT_ALERTS_TEST_DATABASE_URL);
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const DAY_MS = 86_400_000;

type Db = typeof import('../db');
type CronRun = typeof import('../jobs/cron-run');
type Digest = typeof import('../jobs/digest-job');
type Stale = typeof import('../jobs/stale-applications-job');
type PageAlerts = typeof import('../jobs/page-change-alerts');
type PageChanges = typeof import('../watchlist/page-changes');
type PageHash = typeof import('../watchlist/page-hash');
type Settings = typeof import('../settings');

describe('repeating messages on a disposable Postgres', { skip: ENABLED ? false : 'set REPEAT_ALERTS_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let cron: CronRun;
  let digest: Digest;
  let stale: Stale;
  let pageAlerts: PageAlerts;
  let pageChanges: PageChanges;
  let pageHash: PageHash;
  let settings: Settings;
  const realFetch = globalThis.fetch;
  /** Every Telegram message the jobs sent, in order. */
  let sent: string[] = [];
  /** Set to make the next sends fail, as a Telegram outage would. */
  let failSends = false;

  before(async () => {
    await assertDisposableTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    cron = require('../jobs/cron-run') as CronRun;
    digest = require('../jobs/digest-job') as Digest;
    stale = require('../jobs/stale-applications-job') as Stale;
    pageAlerts = require('../jobs/page-change-alerts') as PageAlerts;
    pageChanges = require('../watchlist/page-changes') as PageChanges;
    pageHash = require('../watchlist/page-hash') as PageHash;
    settings = require('../settings') as Settings;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith('https://api.telegram.org/')) throw new Error(`unexpected request to ${String(url)}`);
      if (failSends) return new Response('{"ok":false,"description":"Bad Gateway"}', { status: 502 });
      sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await db.prisma.$disconnect();
  });

  beforeEach(async () => {
    sent = [];
    failSends = false;
    await db.prisma.job.deleteMany({});
    await db.prisma.company.deleteMany({});
    await db.prisma.cronRun.deleteMany({});
    await db.prisma.notificationTarget.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
    await settings.getSettings();
    await db.prisma.appSettings.updateMany({
      data: { telegramEnabled: true, sourceHealthAlerts: true, applicationTrackingEnabled: true, staleApplicationsDigestEnabled: true },
    });
    // A plain token, not a fingerprint: read as it is, so no secret store is touched.
    await db.prisma.notificationTarget.create({ data: { name: 'test chat', botToken: 'test-token', chatId: '1', active: true } });
  });

  const runDigest = () => cron.recordCronRun('digest', digest.runDigestJob);
  const runStale = () => cron.recordCronRun('stale-applications', stale.runStaleApplicationsJob);

  it('names the failing sources in full once, then folds them while nothing changes, then names them again on a new failure', async () => {
    const company = (name: string) =>
      db.prisma.company.create({ data: { name, atsType: 'GREENHOUSE', atsToken: name.toLowerCase(), active: true, consecutiveFailures: 37, lastFetchStatus: 'unknown' } });
    await Promise.all(['365scores', 'Alice', 'Artlist'].map(company));

    await runDigest();
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /3 quiet sources/);
    assert.match(sent[0]!, /unknown error ×37/);

    // Overnight: fourteen more failed reads, the same three sources, the same error.
    await db.prisma.company.updateMany({ data: { consecutiveFailures: 51 } });
    await runDigest();
    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /3 sources are still failing\*, as in the last digest: 365scores, Alice, Artlist/);
    assert.doesNotMatch(sent[1]!, /×51/);

    // One of them fails in a new way: the list is in full again.
    await db.prisma.company.updateMany({ where: { name: 'Artlist' }, data: { lastFetchStatus: 'network', consecutiveFailures: 52 } });
    await runDigest();
    assert.match(sent[2]!, /Artlist \\\(GREENHOUSE, unreachable ×52\\\)/);
  });

  const BEAT = 50 * 60 * 1000;

  // Two workers on one database reach the 08:00 beat in the same second. The
  // second client is a pool of its own, as a second process would have.
  it('two workers that start the same digest in the same second send it once', async () => {
    const other = newPrismaClient(TEST_URL!, { connections: 2 });
    try {
      const now = new Date();
      const claims = await Promise.all(
        Array.from({ length: 8 }, (_, i) => cron.claimBeat('digest', now, BEAT, i % 2 === 0 ? db.prisma : (other as typeof db.prisma))),
      );
      assert.equal(claims.filter((c) => c !== null).length, 1);
      assert.equal(await db.prisma.cronRun.count({ where: { name: 'digest' } }), 1);

      // The whole run, twice at once: one message, one row.
      await db.prisma.cronRun.deleteMany({});
      await Promise.all([
        cron.recordCronRun('digest', digest.runDigestJob, { oncePerBeatMs: BEAT }),
        cron.recordCronRun('digest', digest.runDigestJob, { oncePerBeatMs: BEAT }),
      ]);
      assert.equal(sent.length, 1);
      assert.equal(await db.prisma.cronRun.count({ where: { name: 'digest' } }), 1);

      // A restart inside the hour stands down too.
      assert.equal(await cron.recordCronRun('digest', digest.runDigestJob, { oncePerBeatMs: BEAT }), null);
      assert.equal(sent.length, 1);
    } finally {
      await other.$disconnect();
    }
  });

  it('a failed run does not hold the beat, so a retry on it still sends', async () => {
    failSends = true;
    await assert.rejects(cron.recordCronRun('digest', digest.runDigestJob, { oncePerBeatMs: BEAT }));
    assert.equal(sent.length, 0);
    failSends = false;
    await cron.recordCronRun('digest', digest.runDigestJob, { oncePerBeatMs: BEAT });
    assert.equal(sent.length, 1);
    // Another beat is another claim: a run on two different names never blocks the other.
    assert.notEqual(await cron.claimBeat('stale-applications', new Date(), BEAT), null);
  });

  it('a match in a digest Telegram refused is listed in the next one, and the refused digest moves no state', async () => {
    const company = await db.prisma.company.create({
      data: { name: 'Artlist', atsType: 'GREENHOUSE', atsToken: 'artlist', active: true, consecutiveFailures: 40, lastFetchStatus: 'unknown' },
    });
    await runDigest();
    assert.match(sent[0]!, /1 quiet source/);
    await db.prisma.job.create({
      data: { companyId: company.id, externalId: 'm-1', title: 'Staff Engineer', url: 'https://example.test/m1', location: 'Remote', description: 'x', postedAt: new Date(), status: 'NEW', fitScore: 88 },
    });
    failSends = true;
    await assert.rejects(runDigest());
    failSends = false;
    await runDigest();
    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /Staff Engineer/);
    // The refused digest wrote no state: this one compares with the last one that was read, and folds.
    assert.match(sent[1]!, /still failing/);
  });

  it('sends the no-answer list once, nothing the next day, only the new one after that, and keeps it through a failed send', async () => {
    const company = await db.prisma.company.create({ data: { name: 'Acme', atsType: 'GREENHOUSE', atsToken: 'acme', active: true } });
    let n = 0;
    const applied = (daysAgo: number) =>
      db.prisma.job.create({
        data: {
          companyId: company.id,
          externalId: `stale-${++n}`,
          title: `Role ${n} &amp;middot; Remote`,
          url: `https://example.test/${n}`,
          location: 'Remote',
          description: 'x',
          postedAt: new Date(),
          status: 'APPLIED',
          pipelineStage: 'applied',
          appliedAt: new Date(Date.now() - daysAgo * DAY_MS),
        },
      });
    for (let i = 0; i < 6; i++) await applied(20 + i);

    await runStale();
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /^6 applications have had no answer/);
    assert.doesNotMatch(sent[0]!, /&amp;|&middot;/);
    assert.match(sent[0]!, /Role 1 · Remote/);

    // The next morning, as after a restart: the state is read back from the run row.
    await runStale();
    assert.equal(sent.length, 1, 'nothing new: no message');

    // One application crosses the fourteen days, while Telegram is down.
    await applied(15);
    failSends = true;
    await assert.rejects(runStale());
    assert.equal(sent.length, 1);

    // Telegram is back: the new one is still news.
    failSends = false;
    await runStale();
    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /^1 more application has had no answer/);
    assert.match(sent[1]!, /Role 7/);
    assert.doesNotMatch(sent[1]!, /Role 1 /);
    assert.match(sent[1]!, /6 applications listed in earlier reminders are still waiting/);

    await runStale();
    assert.equal(sent.length, 2);
  });

  it('watches a careers page line by line: a baseline, a reorder, a real change, the day after', async () => {
    const company = await db.prisma.company.create({
      data: { name: 'Airwallex', atsType: 'CAREER_PAGE', atsToken: 'https://careers.example.com/', active: true, lastContentHash: 'f'.repeat(32) },
    });
    const html = (...lines: string[]) => `<html><body>${lines.map((l) => `<p>${l}</p>`).join('')}</body></html>`;
    const schedule = await settings.getSchedule();
    const read = async (body: string, now = new Date()) => {
      const row = await db.prisma.company.findUniqueOrThrow({ where: { id: company.id } });
      const decision = pageHash.decideChange({ ...row, contentWatch: pageHash.readContentWatch(row.contentWatch) }, body, now);
      const base = { companyId: company.id, companyName: company.name, url: company.atsToken };
      pageChanges.beginPageChangeTick();
      if (decision.kind === 'first') pageChanges.stagePageChange({ ...base, kind: 'first', hash: decision.hash, lines: decision.lines });
      if (decision.kind === 'changed') pageChanges.stagePageChange({ ...base, kind: 'changed', hash: decision.hash, change: decision.change });
      await pageAlerts.recordPageChanges();
      await pageAlerts.deliverPageChanges(now, schedule);
      return decision.kind;
    };

    // A row from before the line-by-line watch: a silent baseline.
    assert.equal(await read(html('Featured jobs', 'Senior Counsel', 'Sales Manager')), 'first');
    // The same roles in another order: nothing.
    assert.equal(await read(html('Featured jobs', 'Sales Manager', 'Senior Counsel')), 'unchanged');
    assert.equal(sent.length, 0);
    // A role arrived: one notice that names it.
    assert.equal(await read(html('Featured jobs', 'Sales Manager', 'Senior Counsel', 'Staff Engineer')), 'changed');
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /lines added: 1, removed: 0/);
    assert.match(sent[0]!, /“Staff Engineer”/);
    // The next morning, the same page: no second notice.
    assert.equal(await read(html('Staff Engineer', 'Featured jobs', 'Sales Manager', 'Senior Counsel'), new Date(Date.now() + DAY_MS + 1)), 'unchanged');
    assert.equal(sent.length, 1);
  });

  it('after the upgrade: a change already waiting is still sent, a refused notice waits, a held change arrives the next day', async () => {
    // A row from before the update with a change waiting to be sent, and no lines yet.
    const company = await db.prisma.company.create({
      data: {
        name: 'Airwallex', atsType: 'CAREER_PAGE', atsToken: 'https://careers.example.com/', active: true,
        lastContentHash: 'a'.repeat(32), pendingContentHash: 'b'.repeat(32), pendingContentChangedAt: new Date(),
      },
    });
    const html = (...lines: string[]) => `<html><body>${lines.map((l) => `<p>${l}</p>`).join('')}</body></html>`;
    const schedule = await settings.getSchedule();
    const read = async (body: string, now: Date) => {
      const row = await db.prisma.company.findUniqueOrThrow({ where: { id: company.id } });
      const decision = pageHash.decideChange({ ...row, contentWatch: pageHash.readContentWatch(row.contentWatch) }, body, now);
      const base = { companyId: company.id, companyName: company.name, url: company.atsToken };
      pageChanges.beginPageChangeTick();
      if (decision.kind === 'first') pageChanges.stagePageChange({ ...base, kind: 'first', hash: decision.hash, lines: decision.lines });
      if (decision.kind === 'changed') pageChanges.stagePageChange({ ...base, kind: 'changed', hash: decision.hash, change: decision.change });
      if (decision.kind === 'held') pageChanges.stagePageChange({ ...base, kind: 'held' });
      await pageAlerts.recordPageChanges();
      await pageAlerts.deliverPageChanges(now, schedule);
      return decision.kind;
    };
    const t0 = new Date();
    const later = (h: number) => new Date(t0.getTime() + h * 60 * 60 * 1000);

    // Telegram is down at the first read after the update: the baseline is taken, nothing is lost.
    failSends = true;
    assert.equal(await read(html('Featured jobs', 'Senior Counsel'), t0), 'first');
    assert.equal(sent.length, 0);
    let row = await db.prisma.company.findUniqueOrThrow({ where: { id: company.id } });
    assert.equal(row.pendingContentHash, 'b'.repeat(32), 'the waiting change is kept');

    // Telegram is back: the change that waited from before the update goes out, in the old one-line form.
    failSends = false;
    assert.equal(await read(html('Featured jobs', 'Senior Counsel'), later(1)), 'unchanged');
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0]!, /lines added/);

    // A role arrives an hour after that notice: held by the once-a-day rule, not lost.
    assert.equal(await read(html('Featured jobs', 'Senior Counsel', 'Staff Engineer'), later(2)), 'held');
    assert.equal(sent.length, 1);
    // A day later it is reported, and Telegram refuses it: it stays pending.
    failSends = true;
    assert.equal(await read(html('Featured jobs', 'Senior Counsel', 'Staff Engineer'), later(26)), 'changed');
    assert.equal(sent.length, 1);
    row = await db.prisma.company.findUniqueOrThrow({ where: { id: company.id } });
    assert.notEqual(row.pendingContentHash, null);
    // The next read, Telegram back: sent once, naming the role.
    failSends = false;
    await read(html('Featured jobs', 'Senior Counsel', 'Staff Engineer'), later(27));
    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /lines added: 1, removed: 0/);
    assert.match(sent[1]!, /“Staff Engineer”/);
    // And never again for the same page.
    await read(html('Staff Engineer', 'Featured jobs', 'Senior Counsel'), later(60));
    assert.equal(sent.length, 2);
  });
});
