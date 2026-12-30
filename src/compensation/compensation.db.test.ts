import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableTestDatabase, disposableRunUrl } from '../isolation/db-test';

/*
 * Levels.fyi rows on a real, disposable Postgres (ADR 1077): hidden from every
 * reader while `compSync.hideLevelsFyi` is on, shown again when it is off, and
 * never deleted. A sync makes no request to Levels.fyi and stores nothing a
 * provider relays from it. What Sync saved before it stopped reading
 * Levels.fyi (an inference: `model.ts:inferredLevelsFyiRows` / `Jobs`) is
 * hidden by its own setting, the same way. SYNTHETIC rows only. Run through `npm run test:db`.
 */

const TEST_URL = disposableRunUrl(process.env.COMPENSATION_TEST_DATABASE_URL);
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';

type Db = typeof import('../db');
type Store = typeof import('./store');
type Model = typeof import('./model');
type Providers = typeof import('./providers');

describe('compensation rows from Levels.fyi on a disposable Postgres', { skip: ENABLED ? false : 'run through npm run test:db' }, () => {
  let db: Db;
  let store: Store;
  let model: Model;
  let providers: Providers;
  const realFetch = globalThis.fetch;
  let requests: string[] = [];

  const row = (over: Record<string, unknown>) => {
    const prepared = model.prepareCompBenchmark({
      companyName: 'Synthetic Co',
      roleTitle: 'Software Engineer',
      level: 'L4',
      location: 'Tel Aviv',
      currency: 'USD',
      baseSalary: 100000,
      stockAnnual: 0,
      bonusAnnual: 0,
      source: 'manual',
      ...over,
    } as never);
    assert.ok(prepared);
    return { ...prepared, createdAt: (over.createdAt as Date | undefined) ?? AFTER };
  };
  // Dates either side of model.ts:LEVELS_FYI_SYNC_ENDED, so the suite reads the same whatever day it runs.
  const BEFORE = new Date('2026-12-20T10:00:00Z');
  const AFTER = new Date('2027-01-15T10:00:00Z');

  before(async () => {
    await assertDisposableTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    store = require('./store') as Store;
    model = require('./model') as Model;
    providers = require('./providers') as Providers;
    globalThis.fetch = (async (url: string | URL) => {
      requests.push(String(url));
      throw new Error(`unexpected request to ${String(url)}`);
    }) as typeof fetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await db.prisma.$disconnect();
  });

  beforeEach(async () => {
    requests = [];
    await db.prisma.compBenchmark.deleteMany({});
    await db.prisma.appSettings.deleteMany({});
    await db.prisma.compBenchmark.createMany({
      data: [
        row({ source: 'levels_fyi', baseSalary: 900000, roleTitle: 'Labelled Levels row' }),
        row({ source: 'linkedin', baseSalary: 800000, roleTitle: 'At a Levels address', sourceUrl: 'https://www.levels.fyi/companies/synthetic/salaries' }),
        row({ source: 'glassdoor', baseSalary: 120000, roleTitle: 'Glassdoor row', sourceUrl: 'https://www.glassdoor.com/x' }),
        row({ source: 'manual', baseSalary: 100000, roleTitle: 'Manual row, no address' }),
      ],
    });
  });

  it('leaves Levels.fyi rows out of the list, the companies, the summaries and the offer comparison', async () => {
    const shown = await store.listCompBenchmarks({ limit: 50 });
    assert.deepEqual(shown.map((r) => r.roleTitle).sort(), ['Glassdoor row', 'Manual row, no address']);
    assert.equal((await store.compCompanies())[0]!.count, 2);

    const summary = await store.getCompanyCompSummary('Synthetic Co');
    assert.equal(summary?.count, 2);
    assert.equal(summary?.medianBaseUsd, 110000);
    const many = await store.getCompanyCompSummaries([model.prepareCompBenchmark(row({}))!.employerKey]);
    assert.equal([...many.values()][0]!.count, 2);

    const offer = model.compareOfferToMarket(110000, summary);
    assert.equal(offer?.cashVsMedianBasePct, 0);
    assert.equal(await store.countLevelsFyiRows(), 2);
  });

  it('shows them again when the person switches the hide off, and never deletes them', async () => {
    await store.setCompSyncConfig({ ...model.defaultCompSyncConfig(), hideLevelsFyi: false });
    assert.equal((await store.listCompBenchmarks({ limit: 50 })).length, 4);
    assert.equal((await store.getCompanyCompSummary('Synthetic Co'))?.count, 4);
    await store.setCompSyncConfig({ ...model.defaultCompSyncConfig(), hideLevelsFyi: true });
    assert.equal((await store.listCompBenchmarks({ limit: 50 })).length, 2);
    assert.equal(await db.prisma.compBenchmark.count(), 4);
  });

  it('a sync with the preset settings asks nobody and says what to do', async () => {
    const res = await store.syncCompanyCompensation('Riskified', { actor: 'user' });
    assert.equal(requests.length, 0);
    assert.equal(res.benchmarksAdded + res.benchmarksUpdated + res.jobsImported, 0);
    assert.deepEqual(res.errors, []);
    assert.equal(res.refusals.length, 1);
    assert.match(res.refusals[0]!, /no compensation provider is set up/);
    assert.equal(await db.prisma.compBenchmark.count(), 4);
  });

  it('a provider that relays Levels.fyi rows has them left out before saving', async () => {
    const io: import('./providers').CompProviderIo = {
      http: async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            { company: 'Relay Co', title: 'Engineer', baseSalary: 150000, source: 'levels.fyi' },
            { company: 'Relay Co', title: 'Engineer II', baseSalary: 160000, url: 'https://www.levels.fyi/companies/relay/salaries' },
            { company: 'Relay Co', title: 'Engineer III', baseSalary: 170000 },
          ]),
      }),
      runCliPipe: async () => ({ code: 1, stdout: '', stderr: '' }),
      callMcp: async () => '',
    };
    const res = await store.syncCompanyCompensation('Relay Co', { actor: 'user', io });
    assert.ok(providers.CompProviderError);
    assert.equal(res.benchmarksAdded, 1);
    assert.equal(res.refusals.length, 1);
    assert.equal(await db.prisma.compBenchmark.count({ where: store.LEVELS_FYI_ROWS }), 2);
  });

  it('hides the LinkedIn-labelled rows Sync saved before it stopped reading Levels.fyi, and shows them again', async () => {
    await db.prisma.compBenchmark.createMany({
      data: [
        row({ source: 'linkedin', baseSalary: 700000, roleTitle: 'Old LinkedIn row', createdAt: BEFORE }),
        row({ source: 'linkedin', baseSalary: 130000, roleTitle: 'New LinkedIn row', createdAt: AFTER }),
        row({ source: 'manual', baseSalary: 90000, roleTitle: 'Old manual row', createdAt: BEFORE }),
      ],
    });
    const titles = async () => (await store.listCompBenchmarks({ limit: 50 })).map((r) => r.roleTitle).sort();
    assert.deepEqual(await titles(), ['Glassdoor row', 'Manual row, no address', 'New LinkedIn row', 'Old manual row']);
    assert.equal((await store.getCompanyCompSummary('Synthetic Co'))?.count, 4);
    assert.equal((await store.countInferredLevelsFyi()).rows, 1);

    await store.setCompSyncConfig({ ...model.defaultCompSyncConfig(), hideInferredLevelsFyi: false });
    assert.ok((await titles()).includes('Old LinkedIn row'));
    assert.equal((await store.getCompanyCompSummary('Synthetic Co'))?.count, 5);
    assert.equal(await db.prisma.compBenchmark.count(), 7);
  });

  it('keeps the jobs Sync stored before that moment out of the job lists, without touching them', async () => {
    const source = await db.prisma.company.upsert({
      where: { atsType_atsToken: { atsType: 'IMPORT', atsToken: 'comp-sync' } },
      create: { name: 'Market & Comp Sync', atsType: 'IMPORT', atsToken: 'comp-sync', active: false },
      update: {},
    });
    await db.prisma.job.deleteMany({ where: { companyId: source.id } });
    const mk = (key: string, fetchedAt: Date) =>
      db.prisma.job.create({
        data: { companyId: source.id, externalId: key, title: key, url: `https://example.invalid/${key}`, location: 'Tel Aviv', description: '', postedAt: fetchedAt, fetchedAt, techMatch: [], redFlags: [] } as never,
      });
    await mk('old-sync-job', BEFORE);
    await mk('new-sync-job', AFTER);
    const listed = async () => {
      const hide = await store.hiddenInferredJobs();
      const rows = await db.prisma.job.findMany({ where: { AND: [{ companyId: source.id }, ...(hide ? [hide] : [])] }, select: { title: true } });
      return rows.map((r) => r.title).sort();
    };
    assert.deepEqual(await listed(), ['new-sync-job']);
    assert.equal((await store.countInferredLevelsFyi()).jobs, 1);

    await store.setCompSyncConfig({ ...model.defaultCompSyncConfig(), hideInferredLevelsFyi: false });
    assert.deepEqual(await listed(), ['new-sync-job', 'old-sync-job']);
    assert.equal(await db.prisma.job.count({ where: { companyId: source.id, status: 'NEW' } }), 2);
    await db.prisma.job.deleteMany({ where: { companyId: source.id } });
  });
});
