// ADR 1070: refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names, before anything opens it.
import './drill-guard';
import assert from 'node:assert/strict';
import { AtsType, type Profile } from '../generated/prisma/client';
import { prisma } from '../db';
import { runAllFetchers } from '../fetchers/index';
import { createProfile, setActiveProfile, updateProfile, blankProfileInput, listActiveProfiles } from '../profiles';
import { runSeed } from '../seed';
import { getSettings, setSourceRollout } from '../settings';
import { evaluateSourceApplicability } from '../source-catalog/applicability';
import { deriveUserMarkets } from '../source-catalog/markets';
import { catalogOffers, placeSource } from '../source-catalog/placement';
import { fetchBlocked, planIsEmpty, type CatalogRow } from '../source-catalog/reconcile';
import { definitionFor } from '../source-catalog/registry';
import { CATALOG_ROW, syncSources } from '../source-catalog/store';
import { packsForSearches, suggestSources } from '../starter-packs/suggest';

/*
 * `npm run drill:sources` (ADR 1056): the catalog against a real Postgres. The
 * unit tests cover the rules; this proves what lives in rows: a first boot
 * creates nothing regional, a re-run changes nothing, a person's row survives
 * every stage, and no company or job is ever deleted.
 *
 * It EMPTIES the company, job and profile tables, so it asks for `--throwaway`
 * and refuses a database holding any job it did not write.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);
const DRILL_DESCRIPTION = 'source catalog drill';

async function assertThrowaway(): Promise<void> {
  assert.ok(process.argv.includes('--throwaway'), 'this drill empties the company, job and profile tables: pass --throwaway to say this database is one');
  const foreign = await prisma.job.count({ where: { NOT: { description: DRILL_DESCRIPTION } } });
  assert.equal(foreign, 0, 'this database holds real jobs: the drill runs on a throwaway database only');
}

async function clean(): Promise<void> {
  await prisma.appSettings.upsert({ where: { id: 1 }, update: { activeProfileId: null, sourceRollout: 'ui', sourceDeclined: [] }, create: { id: 1 } });
  await prisma.job.deleteMany();
  await prisma.company.deleteMany();
  await prisma.profile.deleteMany();
}

async function search(over: Partial<Parameters<typeof updateProfile>[1]>): Promise<Profile> {
  const profile = await createProfile({ ...blankProfileInput(), name: 'Main', workplace: ['ONSITE', 'HYBRID'], ...over });
  await setActiveProfile(profile.id);
  return profile;
}

const rows = (): Promise<CatalogRow[]> => prisma.company.findMany({ select: CATALOG_ROW, orderBy: { id: 'asc' } });
const keys = async (where: { active?: boolean } = {}) => (await prisma.company.findMany({ where, select: { atsType: true, atsToken: true } })).map((c) => `${c.atsType}:${c.atsToken}`).sort();

/** The rows of an install from before the catalog: what the old seed left, of unknown origin. */
async function oldInstall(): Promise<void> {
  const old: [AtsType, string, boolean][] = [
    [AtsType.REMOTEOK, 'remoteok', true],
    [AtsType.REMOTIVE, 'remotive', true],
    [AtsType.JOBICY, 'jobicy', false], // switched off by the person; the seed left it on
    [AtsType.SOLIDJOBS, 'solidjobs', false],
    [AtsType.DEVITJOBS, 'germantechjobs.de', false],
    [AtsType.DEVITJOBS, 'devitjobs.uk', true], // switched on by the person; the seed left it off
    [AtsType.DOU, 'category=PHP&remote', false],
    [AtsType.GREENHOUSE, 'taboola', true],
    [AtsType.GREENHOUSE, 'my-own-board', true],
    [AtsType.FEED, 'https://example.com/jobs.xml', true],
  ];
  for (const [atsType, atsToken, active] of old) {
    await prisma.company.create({ data: { name: atsToken, atsType, atsToken, active, sourceOrigin: 'legacy' } });
  }
}

async function freshInstall(): Promise<void> {
  await clean();
  assert.deepEqual(await runSeed(), { renamed: 0, fresh: true });
  assert.equal((await getSettings()).sourceRollout, 'reconcile');
  assert.equal(await prisma.company.count(), 0);
  await search({});
  await syncSources('drill');
  assert.equal(await prisma.company.count(), 0, 'no place said, nothing created');
  say('✓ a first boot creates nothing, and with no place said nothing regional');

  const profile = (await listActiveProfiles())[0]!;
  await updateProfile(profile.id, { ...blankProfileInput(), name: 'Main', residence: 'IL', countries: ['IL'], workplace: ['ONSITE', 'HYBRID'] });
  await syncSources('drill');
  assert.equal(await prisma.company.count(), 0, 'an office search in Israel has no board to create; its employers are a pack the person previews');
  say('✓ Israel only, office: nothing regional created');

  await updateProfile(profile.id, { ...blankProfileInput(), name: 'Main', residence: 'IL', countries: ['IL', 'US'], workplace: ['ONSITE', 'HYBRID'] });
  await syncSources('drill');
  assert.equal(await prisma.company.count(), 0, 'Israel + USA: Adzuna needs the person\'s key, so nothing is created for them');
  say('✓ Israel + USA: a keyed source is offered, never created');

  await updateProfile(profile.id, { ...blankProfileInput(), name: 'Main', residence: 'IL', countries: ['IL'], workplace: ['REMOTE'] });
  await syncSources('drill');
  assert.deepEqual(await keys(), ['HIMALAYAS:himalayas', 'REMOTIVE:remotive', 'WEWORKREMOTELY:back-end-programming']);
  say('✓ remote from Israel: only boards with proof of eligibility');

  await runSeed();
  assert.equal(await prisma.company.count(), 3, 'a later boot adds nothing back');
  assert.ok(planIsEmpty(await syncSources('drill')), 'a second reconcile plans nothing');
  say('✓ a later boot and a second reconcile change nothing');
}

async function germanyComesAndGoes(): Promise<void> {
  await clean();
  await runSeed();
  await setSourceRollout('enforce');
  const profile = await search({ residence: 'IL', countries: ['IL', 'DE'] });
  await syncSources('drill');
  assert.deepEqual(await keys({ active: true }), ['DEVITJOBS:germantechjobs.de']);
  const germanId = (await rows())[0]!.id;
  await prisma.job.create({ data: { companyId: germanId, externalId: 'kept', title: 'Kept', description: DRILL_DESCRIPTION, url: 'https://example.com/kept', location: 'Berlin', postedAt: new Date() } });

  await updateProfile(profile.id, { ...blankProfileInput(), name: 'Main', residence: 'IL', countries: ['IL'], workplace: ['ONSITE', 'HYBRID'] });
  await syncSources('drill');
  assert.deepEqual(await keys({ active: true }), [], 'switched off');
  assert.equal(await prisma.company.count(), 1, 'the row stays');
  assert.equal(await prisma.job.count({ where: { companyId: germanId } }), 1, 'its job stays');
  const markets = deriveUserMarkets(await listActiveProfiles());
  const [row] = await rows();
  assert.equal(placeSource(row!, markets, true).group, 'historical');
  say('✓ Germany removed: switched off, row and job kept, filed as historical');

  await updateProfile(profile.id, { ...blankProfileInput(), name: 'Main', residence: 'IL', countries: ['IL', 'DE'], workplace: ['ONSITE', 'HYBRID'] });
  await syncSources('drill');
  assert.deepEqual(await keys({ active: true }), ['DEVITJOBS:germantechjobs.de']);
  say('✓ Germany added back: the same row on again');
}

async function existingInstall(): Promise<void> {
  await clean();
  await oldInstall();
  const before = await prisma.company.findMany({ select: { id: true, active: true }, orderBy: { id: 'asc' } });
  await search({ residence: 'IL', countries: ['IL'] });

  await runSeed();
  await syncSources('drill');
  let after = await prisma.company.findMany({ select: { id: true, active: true }, orderBy: { id: 'asc' } });
  assert.deepEqual(after, before, 'at the default stage nothing changes state');
  assert.equal((await prisma.company.findFirstOrThrow({ where: { atsType: AtsType.REMOTEOK } })).sourceOrigin, 'system');
  assert.equal((await prisma.company.findFirstOrThrow({ where: { atsType: AtsType.GREENHOUSE, atsToken: 'taboola' } })).sourceOrigin, 'starter_pack');
  assert.equal((await prisma.company.findFirstOrThrow({ where: { atsToken: 'my-own-board' } })).sourceOrigin, 'legacy');
  assert.equal((await prisma.company.findFirstOrThrow({ where: { atsType: AtsType.FEED } })).sourceOrigin, 'manual');
  assert.equal((await prisma.company.findFirstOrThrow({ where: { atsToken: 'devitjobs.uk' } })).manualOverride, true);
  assert.equal((await prisma.company.findFirstOrThrow({ where: { atsType: AtsType.JOBICY } })).manualOverride, true);
  say('✓ existing install: classified by proof, `active` untouched at the default stage');

  await setSourceRollout('backfill');
  await syncSources('drill');
  await setSourceRollout('enforce');
  await syncSources('drill');
  after = await prisma.company.findMany({ select: { id: true, active: true }, orderBy: { id: 'asc' } });
  assert.equal(after.length, before.length, 'no row is deleted');
  const on = await keys({ active: true });
  assert.ok(!on.includes('REMOTEOK:remoteok'), 'an untouched system row outside the markets goes off');
  for (const kept of ['DEVITJOBS:devitjobs.uk', 'GREENHOUSE:my-own-board', 'GREENHOUSE:taboola', 'FEED:https://example.com/jobs.xml']) {
    assert.ok(on.includes(kept), `${kept} stays on`);
  }
  assert.ok(!(await keys({ active: true })).includes('JOBICY:jobicy'), 'the one the person switched off stays off');
  assert.ok(planIsEmpty(await syncSources('drill')));
  say('✓ enforce: only provable system rows go off; manual, unknown-origin and pack rows stay; idempotent');
}

async function theWorkerHonoursIt(): Promise<void> {
  await clean();
  await runSeed();
  await search({ residence: 'IL', countries: ['IL'] });
  const company = await prisma.company.create({
    data: { name: 'Stale', atsType: AtsType.SOLIDJOBS, atsToken: 'solidjobs', active: true, sourceOrigin: 'system', locationManaged: true },
  });
  await setSourceRollout('enforce');
  const markets = deriveUserMarkets(await listActiveProfiles());
  assert.equal(fetchBlocked((await rows())[0]!, markets, 'enforce'), true);
  // Not reconciled yet, so the row is still active: the walk's own gate must stop it, with no request made.
  const walk = await runAllFetchers();
  assert.equal(walk.results.length, 0);
  assert.equal((await prisma.company.findUniqueOrThrow({ where: { id: company.id } })).lastFetchedAt, null, 'never read');
  say('✓ the worker does not read a system source outside the markets');
}

function oneEngineEverywhere(): void {
  const il = { name: 'IL', countries: ['IL'], regions: [], workplace: ['ONSITE' as const, 'HYBRID' as const], stackRequired: ['php', 'typescript'], residence: 'IL', relocation: 'no' };
  const markets = deriveUserMarkets([il]);
  assert.deepEqual(suggestSources([il], [], { unlocked: ['ADZUNA', 'FRANCETRAVAIL'] }), []);
  assert.deepEqual(packsForSearches([il]), ['il-product']);
  const offers = catalogOffers(new Set(), markets).filter((o) => o.group !== 'other');
  assert.deepEqual(offers.map((o) => o.key), ['pack:il-product']);
  assert.equal(evaluateSourceApplicability(definitionFor('GREENHOUSE', 'taboola'), markets).status, 'RELEVANT');
  say('✓ onboarding, suggestions, packs and /sources give one answer for Israel');
}

async function main(): Promise<void> {
  await assertThrowaway();
  await freshInstall();
  await germanyComesAndGoes();
  await existingInstall();
  await theWorkerHonoursIt();
  oneEngineEverywhere();
  await clean();
  say('source catalog drill: all held');
}

main()
  .catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
