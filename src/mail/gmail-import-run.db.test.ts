import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableDatabase } from '../scripts/smoke-guard';
import type { GmailFetch } from './gmail-read';
import type { RelevanceContext } from './gmail-import-plan';
import { buildConsent, type GmailImportSettings } from './gmail-import-policy';

/*
 * Phase 3 end to end on a disposable Postgres, with a fake Gmail (synthetic mail only):
 *   SMOKE_DISPOSABLE_DATABASE=1 GMAIL_IMPORT_TEST_DATABASE_URL=postgresql://…/scratch
 * No live Gmail, no Keychain, no AI, no scheduler. Without both variables the suite is skipped.
 */

const TEST_URL = process.env.GMAIL_IMPORT_TEST_DATABASE_URL;
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
const HOUR = 3_600_000;
const NOW = new Date('2026-12-22T09:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const SENDER = 'jobs-alerts@indeed.com';
const QUERY = 'from:alerts';
const EMPLOYER = 'Synthetic Works Ltd';
const LIMITS = { maxMessages: 2, maxCandidates: 25, maxImported: 10 };
const PM_TEXT = 'We are looking for a Senior Product Manager to own the roadmap, run analytics, and manage stakeholders across a payments platform. Five years of product experience expected.';

const PROFILE = { id: 1, countries: [], regions: [], cities: [], workplace: [], includedTitles: ['Senior Product Manager'], excludedTerms: [], seniority: ['senior'], careerSourceId: null };
const CAREER = [
  { id: 1, kind: 'role', status: 'confirmed', evidenceLevel: 'verified', employer: 'Synthetic Works', role: 'Senior Product Manager', skills: ['roadmap', 'analytics', 'stakeholder management'], metrics: ['grew activation 20%'], text: 'Led product roadmap and analytics for a payments platform.' },
  { id: 2, kind: 'achievement', status: 'confirmed', evidenceLevel: 'user_confirmed', employer: 'Synthetic Works', role: 'Senior Product Manager', skills: ['analytics'], metrics: ['cut churn 10%'], text: 'Reduced churn with analytics-driven experiments.' },
];
const CONTEXT: RelevanceContext = { profile: PROFILE, careerItems: CAREER as never, claims: [] };

type Db = typeof import('../db');
type Store = typeof import('./gmail-import-store');
type Run = typeof import('./gmail-import-run');
type Settings = typeof import('../settings');

/** A synthetic alert: a strong posting for the stored employer, at a given second before now. */
const alert = (id: string, secondsBeforeNow: number, postings: { title: string; company: string; url: string; text?: string }[]) => {
  const date = new Date((NOW_SEC - secondsBeforeNow) * 1000);
  const body = postings.flatMap((p) => [`${p.title} at ${p.company}`, p.url, 'Job description', p.text ?? PM_TEXT, '']);
  const eml = [`From: Synthetic Alerts <${SENDER}>`, `Subject: Synthetic alert ${id}`, `Date: ${date.toUTCString()}`, 'Content-Type: text/plain; charset=utf-8', '', ...body].join('\r\n');
  return { id, timeSec: NOW_SEC - secondsBeforeNow, eml };
};

/** A fake Gmail honouring the window query, pages, and per-id transient failures. */
function fakeGmail(messages: { id: string; timeSec: number; eml: string }[], options: { failRaw?: Map<string, number>; pageSize?: number } = {}): GmailFetch {
  return async (input: string) => {
    const url = new URL(input);
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (url.pathname.endsWith('/messages') && url.searchParams.has('q')) {
      const q = url.searchParams.get('q') ?? '';
      const after = Number(/after:(\d+)/.exec(q)?.[1] ?? 0);
      const before = Number(/before:(\d+)/.exec(q)?.[1] ?? Number.MAX_SAFE_INTEGER);
      const pool = messages.filter((m) => m.timeSec >= after && m.timeSec < before).sort((a, b) => b.timeSec - a.timeSec);
      const offset = Number((url.searchParams.get('pageToken') ?? 'p:0').slice(2));
      const size = Math.min(Number(url.searchParams.get('maxResults') ?? 100), options.pageSize ?? 100);
      const body: Record<string, unknown> = { messages: pool.slice(offset, offset + size).map((m) => ({ id: m.id, threadId: m.id })) };
      if (offset + size < pool.length) body.nextPageToken = `p:${offset + size}`;
      return json(body);
    }
    const raw = /\/messages\/([^/?]+)\?format=raw/.exec(url.pathname + url.search);
    if (raw) {
      const id = decodeURIComponent(raw[1]!);
      const left = options.failRaw?.get(id) ?? 0;
      if (left > 0) {
        options.failRaw?.set(id, left - 1);
        return json({ error: { status: 'RESOURCE_EXHAUSTED', details: [] } }, 429);
      }
      const message = messages.find((m) => m.id === id);
      return json({ raw: Buffer.from(message?.eml ?? '').toString('base64url') });
    }
    return json({}, 404);
  };
}

describe('Gmail automatic import, end to end, on a disposable Postgres', { skip: ENABLED ? false : 'set GMAIL_IMPORT_TEST_DATABASE_URL and SMOKE_DISPOSABLE_DATABASE=1' }, () => {
  let db: Db;
  let store: Store;
  let run: Run;
  let settings: Settings;
  let ack: typeof import('./gmail-import-ack');

  before(async () => {
    assertDisposableDatabase({ explicitUrl: TEST_URL, usesBuiltIn: false, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE });
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    store = require('./gmail-import-store') as Store;
    run = require('./gmail-import-run') as Run;
    settings = require('../settings') as Settings;
    ack = require('./gmail-import-ack') as typeof import('./gmail-import-ack');
  });

  const reset = async () => {
    await db.prisma.gmailImportAck.deleteMany({});
    await db.prisma.gmailImportedJob.deleteMany({});
    await db.prisma.gmailImportRun.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
    await db.prisma.job.deleteMany({ where: { company: { atsToken: { startsWith: 'synthetic-e2e' } } } });
    // Every company with the test's employer name goes, whatever its token: a second one would make the name ambiguous.
    await db.prisma.job.deleteMany({ where: { company: { name: EMPLOYER } } });
    await db.prisma.company.deleteMany({ where: { OR: [{ atsToken: { startsWith: 'synthetic-e2e' } }, { name: EMPLOYER }] } });
    await db.prisma.company.create({ data: { name: EMPLOYER, atsType: 'MANUAL', atsToken: 'synthetic-e2e-stored', active: false } });
  };
  const approve = async () => {
    await store.setImportAllowlist({ senders: [SENDER], domains: [] });
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS }), { ok: true });
    // The person has seen the preview of these exact settings and acknowledged it.
    const shown = ack.importFingerprint({ query: QUERY, allowlist: { senders: [SENDER], domains: [] }, limits: LIMITS });
    assert.equal((await ack.recordPreviewAcknowledgement({ query: QUERY, allowlist: { senders: [SENDER], domains: [] }, limits: LIMITS, shownFingerprint: shown, now: NOW })).ok, true);
  };
  // The fixtures test the write path, so every board is verified here. The default run (no list) writes nothing.
  const deps = (fetcher: GmailFetch, now = NOW, query = QUERY) => ({ accessToken: 'synthetic-token', query, connected: true, flag: true, judgeContexts: [CONTEXT], now, fetcher, verifiedSources: ['indeed', 'linkedin', 'himalayas'] as const });
  const jobs = () => db.prisma.job.findMany({ where: { company: { OR: [{ atsToken: { startsWith: 'synthetic-e2e' } }, { name: EMPLOYER }] } }, include: { company: true }, orderBy: { id: 'asc' } });
  const runs = () => db.prisma.gmailImportRun.findMany({ orderBy: { id: 'asc' } });
  const companyCount = () => db.prisma.company.count({ where: { OR: [{ atsToken: { startsWith: 'synthetic-e2e' } }, { name: EMPLOYER }] } });

  before(async () => { await reset(); });
  after(async () => {
    await db.prisma.gmailImportAck.deleteMany({});
    await db.prisma.gmailImportedJob.deleteMany({});
    await db.prisma.gmailImportRun.deleteMany({});
    await db.prisma.job.deleteMany({ where: { company: { name: EMPLOYER } } });
    await db.prisma.company.deleteMany({ where: { OR: [{ atsToken: { startsWith: 'synthetic-e2e' } }, { name: EMPLOYER }] } });
    await db.prisma.$disconnect();
  });

  it('a preview reads and plans but writes no run, no job and no company', async () => {
    await reset();
    await approve();
    const msgs = [alert('p1', 3 * 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2ee1' }])];
    const beforeCompanies = await companyCount();
    const result = await run.previewImport(deps(fakeGmail(msgs)));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.preview.wouldWrite, 1);
    assert.equal((await runs()).length, 0, 'no run row');
    assert.equal((await jobs()).length, 0, 'no job');
    assert.equal(await companyCount(), beforeCompanies, 'no company');
  });

  it('a run writes the strong posting under its stored employer, and refuses a strong posting whose employer is not stored', async () => {
    await reset();
    await approve();
    const msgs = [
      alert('r1', 3 * 3600, [
        { title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2ee2' },
        { title: 'Senior Product Manager', company: 'Synthetic Unknown Startup Ltd', url: 'https://www.indeed.com/viewjob?jk=synthe2ee3' },
      ]),
    ];
    const beforeCompanies = await companyCount();
    const result = await run.runImport(deps(fakeGmail(msgs)));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, 1);
    assert.equal(result.unresolved, 1);
    const stored = await jobs();
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.company.name, EMPLOYER);
    assert.equal(stored[0]!.status, 'NEW');
    assert.equal(await companyCount(), beforeCompanies, 'no company was created for the unknown employer');
  });

  it('a window over the limit is drained over several runs, each posting written once, and the cursor moves every time', async () => {
    await reset();
    await approve();
    const msgs = [5, 4, 3, 2, 1].map((n, i) => alert(`b${i}`, n * 1800, [{ title: 'Senior Product Manager', company: EMPLOYER, url: `https://www.indeed.com/viewjob?jk=synthe2ebatch${i}` }]));
    const fetcher = fakeGmail(msgs);
    const first = await run.runImport(deps(fetcher));
    assert.equal(first.ok && first.remaining, true, 'the first run covers part of the window');
    let guard = 0;
    let last = first;
    let now = NOW;
    while (last.ok && last.remaining && guard++ < 10) {
      now = new Date(now.getTime() + HOUR);
      last = await run.runImport(deps(fetcher, now));
    }
    assert.equal(last.ok, true);
    assert.equal(last.ok && last.remaining, false, 'the window is drained');
    const stored = await jobs();
    assert.equal(stored.length, 5, 'each posting written once');
    assert.equal(new Set(stored.map((j) => j.url)).size, 5);
    const cursors = (await runs()).map((r) => r.cursorAfter);
    assert.equal(cursors.every((c) => c !== null), true, 'every run advanced the cursor');
  });

  it('a transient Gmail failure stops the run before anything is written; the retry writes each posting once', async () => {
    await reset();
    await approve();
    const msgs = [alert('t1', 2 * 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2eta' }]), alert('t2', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2etb' }])];
    const failing = await run.runImport(deps(fakeGmail(msgs, { failRaw: new Map([[msgs[1]!.id, 1]]) })));
    assert.equal(failing.ok, false);
    assert.equal((await jobs()).length, 0, 'nothing written from the failed read');
    const failedRun = (await runs())[0]!;
    assert.equal(failedRun.status, 'FAILED');
    assert.equal(failedRun.failureCategory, 'quota');
    assert.equal(failedRun.cursorAfter, null, 'the cursor did not move');
    const retry = await run.runImport(deps(fakeGmail(msgs), new Date(NOW.getTime() + HOUR)));
    assert.equal(retry.ok, true);
    assert.equal((await jobs()).length, 2);
    const again = await run.runImport(deps(fakeGmail(msgs), new Date(NOW.getTime() + 2 * HOUR)));
    assert.equal(again.ok && again.created, 0, 'a later run over the same mail writes nothing twice');
  });

  it('with the flag off nothing runs: no run row, no read result, no write', async () => {
    await reset();
    await approve();
    const msgs = [alert('f1', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2efa' }])];
    const result = await run.runImport({ ...deps(fakeGmail(msgs)), flag: false });
    assert.equal(result.ok, false);
    assert.equal((await runs()).length, 0);
    assert.equal((await jobs()).length, 0);
  });

  it('when the overlap alone fills the limit, the run still moves the cursor forward', async () => {
    await reset();
    await approve();
    // A finished run with its cursor at 2 hours ago; three messages in the overlap just before it, two new ones after.
    const cursorAt = new Date(NOW.getTime() - 2 * HOUR);
    await db.prisma.gmailImportRun.create({
      data: { status: 'SUCCEEDED', policyVersion: 'gmail-import-v1', startedAt: cursorAt, completedAt: cursorAt, windowEnd: cursorAt, cursorAfter: require('./gmail-import-policy').protectCursor(await settings.getInstanceId(), 'gmail-import-v1', cursorAt) },
    });
    const msgs = [
      alert('o1', 2 * 3600 + 1200, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2eo1' }]),
      alert('o2', 2 * 3600 + 900, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2eo2' }]),
      alert('o3', 2 * 3600 + 600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2eo3' }]),
      alert('n1', 3000, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2en1' }]),
      alert('n2', 1500, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2en2' }]),
    ];
    const result = await run.runImport(deps(fakeGmail(msgs)));
    assert.equal(result.ok, true);
    const latest = (await runs()).at(-1)!;
    assert.ok(latest.cursorAfter !== null);
    const opened = require('./gmail-import-policy').openCursor(await settings.getInstanceId(), latest.cursorAfter, 'gmail-import-v1') as Date;
    assert.ok(opened.getTime() > cursorAt.getTime(), 'the cursor moved forward past the old one, not stuck behind a full overlap');
  });

  it('undo removes the untouched jobs of a run and keeps the company', async () => {
    await reset();
    await approve();
    const msgs = [alert('u1', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2eua' }])];
    const result = await run.runImport(deps(fakeGmail(msgs)));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const companiesBefore = await companyCount();
    assert.deepEqual(await store.undoImportRun(result.runId), { ok: true, removed: 1, kept: 0 });
    assert.equal((await jobs()).length, 0);
    assert.equal(await companyCount(), companiesBefore);
  });

  it('with the flag on and no consent, a scheduled run is refused as missing consent: no mail is read and no run row is made', async () => {
    await reset();
    await store.setImportAllowlist({ senders: [SENDER], domains: [] });
    const mailRead = async () => {
      throw new Error('a Gmail read was attempted without consent');
    };
    const result = await run.runImport(deps(mailRead));
    assert.deepEqual(result, { ok: false, reason: 'missing' });
    assert.equal((await runs()).length, 0, 'no run row, so the cursor cannot move');
    assert.equal((await jobs()).length, 0);
  });

  it('a run needs a preview acknowledgement: without one nothing begins and no run row is made', async () => {
    await reset();
    await store.setImportAllowlist({ senders: [SENDER], domains: [] });
    assert.deepEqual(await store.grantImportConsent({ now: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: LIMITS }), { ok: true });
    const msgs = [alert('a1', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2ea1' }])];
    const result = await run.runImport(deps(fakeGmail(msgs)));
    assert.deepEqual(result, { ok: false, reason: 'no-acknowledgement' });
    assert.equal((await runs()).length, 0, 'no run row, so the cursor cannot move');
    assert.equal((await jobs()).length, 0);
  });

  it('a stale preview cannot be acknowledged after a setting changed', async () => {
    await reset();
    await approve();
    const oldFingerprint = ack.importFingerprint({ query: QUERY, allowlist: { senders: [SENDER], domains: [] }, limits: LIMITS });
    const other = await ack.recordPreviewAcknowledgement({ query: 'from:changed', allowlist: { senders: [SENDER], domains: [] }, limits: LIMITS, shownFingerprint: oldFingerprint, now: NOW });
    assert.deepEqual(other, { ok: false, reason: 'stale-preview' });
  });

  it('changing the saved query cancels the acknowledgement: the run is refused until a new preview is acknowledged', async () => {
    await reset();
    await approve();
    const msgs = [alert('c1', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2ec1' }])];
    const refused = await run.runImport(deps(fakeGmail(msgs), NOW, 'from:changed'));
    assert.deepEqual(refused, { ok: false, reason: 'no-acknowledgement' });
    assert.equal((await runs()).length, 0);
    const accepted = await run.runImport(deps(fakeGmail(msgs)));
    assert.equal(accepted.ok, true, 'the original settings still have their acknowledgement');
  });

  it('production wiring with the flag off: the run is refused by the gate, and no run row is made', async () => {
    await reset();
    await approve();
    const production = require('./gmail-import-production') as typeof import('./gmail-import-production');
    const allowlist = { senders: ['jobs-alerts@indeed.com'], domains: [] as string[] };
    const settings: GmailImportSettings = {
      consent: buildConsent({ consentedAt: NOW, timezone: 'Europe/Berlin', firstRunLookbackHours: 24, limits: { maxMessages: 25, maxCandidates: 25, maxImported: 10 }, allowlist }),
      allowlist,
    };
    const loaders = {
      settings: async () => settings,
      credential: async () => ({ clientId: 'synthetic-client', refreshToken: 'synthetic-refresh' }) as never,
      clientSecret: async () => 'synthetic-secret',
      accessToken: async () => 'synthetic-token',
      query: async () => QUERY,
      profiles: async () => ({ ok: true as const, contexts: [CONTEXT] }),
    };
    const result = await production.runImportWithWiring({ now: NOW, flag: false }, loaders);
    assert.deepEqual(result, { ok: false, reason: 'flag-off' });
    assert.equal((await runs()).length, 0);
    assert.equal((await jobs()).length, 0);
  });

  it('with no verified source (the default), a relevant posting is preview-only: nothing is written', async () => {
    await reset();
    await approve();
    const msgs = [alert('p1', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthepreview1' }])];
    const result = await run.runImport({ ...deps(fakeGmail(msgs)), verifiedSources: [] });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.created, 0);
    assert.equal((await jobs()).length, 0);
  });

  it('a read that fails midway through the preview returns its category, keeps no run row, and writes nothing', async () => {
    await reset();
    await approve();
    const msgs = [
      alert('m1', 2 * 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthemid0001' }]),
      alert('m2', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthemid0002' }]),
    ];
    const result = await run.previewImport(deps(fakeGmail(msgs, { failRaw: new Map([[msgs[1]!.id, 1]]) })));
    assert.deepEqual(result, { ok: false, reason: 'quota' });
    assert.equal((await runs()).length, 0, 'a preview never creates a run row');
    assert.equal((await jobs()).length, 0);
  });

  it('the preview reports the fingerprint the person must acknowledge', async () => {
    await reset();
    await approve();
    const msgs = [alert('f2', 3600, [{ title: 'Senior Product Manager', company: EMPLOYER, url: 'https://www.indeed.com/viewjob?jk=synthe2ef2' }])];
    const result = await run.previewImport(deps(fakeGmail(msgs)));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.preview.fingerprint, ack.importFingerprint({ query: QUERY, allowlist: { senders: [SENDER], domains: [] }, limits: LIMITS }));
    assert.equal(await ack.hasValidAcknowledgement({ query: QUERY, allowlist: { senders: [SENDER], domains: [] }, limits: LIMITS }), true);
  });
});
