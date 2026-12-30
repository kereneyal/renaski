import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableTestDatabase, disposableRunUrl } from '../isolation/db-test';
import { NO_OCCUPATION_FILTER } from './occupation-filter';

/*
 * The /discover occupation filters and the occupation backfill on a real,
 * disposable PostgreSQL (ADR 1083, ADR 1077). SYNTHETIC listings only.
 * Run through `npm run test:db`; skipped by a plain `npm test`.
 */

const TEST_URL = disposableRunUrl(process.env.DISCOVER_OCCUPATION_TEST_DATABASE_URL);
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';

type Db = typeof import('../db');
type Store = typeof import('./store');
type Listing = typeof import('../occupations/listing');

describe('discover occupations on a disposable Postgres', { skip: ENABLED ? false : 'run through npm run test:db' }, () => {
  let db: Db;
  let store: Store;
  let listing: Listing;
  let profileId = 0;

  const SYNTHETIC = [
    { title: 'Registered Nurse', description: 'Valid nursing license required. Night shifts. Full-time.' },
    { title: 'קופאי/ת לסניף', description: 'משרה חלקית. ללא ניסיון.' },
    { title: 'עובד/ת מחסן', description: 'עבודה במשמרות.' },
    { title: 'מורה לבית ספר יסודי', description: 'תואר ראשון בחינוך - חובה.' },
    { title: 'VP Product', description: '10+ years of product experience.' },
    { title: 'Team Member', description: 'Join us.' },
  ];

  before(async () => {
    await assertDisposableTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    db = require('../db') as Db;
    store = require('./store') as Store;
    listing = require('../occupations/listing') as Listing;
    const { prisma } = db;
    const profile = await prisma.discoverProfile.create({ data: { name: 'Synthetic', includedTitles: ['*'], titlesApproved: true } });
    profileId = profile.id;
    for (const [i, s] of SYNTHETIC.entries()) {
      const base = {
        canonicalUrl: `https://example.test/jobs/${i}`,
        title: s.title,
        normalizedTitle: s.title.toLowerCase(),
        employerName: 'Synthetic Employer',
        primaryLocation: 'Haifa',
        rawLocation: 'Haifa',
        normalizedLocation: 'haifa',
        descriptionText: s.description,
        contentHash: `hash-${i}`,
      };
      // The first listing is stored as a row from before ADR 1083: no columns read yet.
      const data =
        i === 0
          ? base
          : { ...base, ...listing.occupationColumns({ title: s.title, department: null, descriptionText: s.description, employmentType: null }) };
      const row = await prisma.discoverListing.create({ data });
      await prisma.discoverResult.create({ data: { profileId, listingId: row.id } });
    }
  });

  after(async () => {
    await db?.prisma.$disconnect();
  });

  const titles = async (occupation = NO_OCCUPATION_FILTER) =>
    (await store.listDiscoverResults({ profileId, occupation })).items.map((i) => i.listing.title).sort();

  it('a row stored before the columns existed is read by the backfill', async () => {
    const before = await db.prisma.discoverListing.findFirstOrThrow({ where: { title: 'Registered Nurse' } });
    assert.equal(before.taxonomyVersion, null);
    assert.equal(await store.readListingOccupations(), 1);
    const after = await db.prisma.discoverListing.findFirstOrThrow({ where: { title: 'Registered Nurse' } });
    assert.deepEqual(after.occupationFamilies, ['healthcare']);
    assert.deepEqual(after.requiredLicenses, ['nursing-license']);
    assert.equal(await store.readListingOccupations(), 0);
  });

  it('no filter shows every listing', async () => {
    assert.equal((await titles()).length, SYNTHETIC.length);
  });

  it('a family filter finds its occupations, in Hebrew and English', async () => {
    assert.deepEqual(await titles({ ...NO_OCCUPATION_FILTER, family: 'healthcare' }), ['Registered Nurse']);
    assert.deepEqual(await titles({ ...NO_OCCUPATION_FILTER, family: 'retail' }), ['קופאי/ת לסניף']);
    assert.deepEqual(await titles({ ...NO_OCCUPATION_FILTER, family: 'product' }), ['VP Product']);
  });

  it('no experience keeps stated and silent entry-level listings, and nothing that asks for experience', async () => {
    assert.deepEqual(await titles({ ...NO_OCCUPATION_FILTER, noExperience: true }), ['עובד/ת מחסן', 'קופאי/ת לסניף']);
  });

  it('no degree hides only the listing that requires one', async () => {
    const shown = await titles({ ...NO_OCCUPATION_FILTER, noDegree: true });
    assert.equal(shown.length, SYNTHETIC.length - 1);
    assert.ok(!shown.includes('מורה לבית ספר יסודי'));
  });

  it('employment type reads what the listing says', async () => {
    assert.deepEqual(await titles({ ...NO_OCCUPATION_FILTER, employment: 'part-time' }), ['קופאי/ת לסניף']);
  });

  it('a profile stores its occupations and seeker facts; an edit without them keeps them', async () => {
    const created = await store.createDiscoverProfile({
      name: 'Synthetic nurse',
      includedTitles: ['Registered Nurse'],
      excludedTerms: [],
      titlesApproved: true,
      occupationIds: ['registered-nurse', 'not-a-job'],
      experienceYears: 0,
      hasDegree: null,
      licenses: ['nursing-license', 'pilot'],
    });
    assert.deepEqual(created.occupationIds, ['registered-nurse']);
    assert.equal(created.experienceYears, 0);
    assert.equal(created.hasDegree, null);
    assert.deepEqual(created.licenses, ['nursing-license']);

    const renamed = await store.updateDiscoverProfile(created.id, {
      name: 'Renamed',
      includedTitles: ['Registered Nurse'],
      excludedTerms: [],
    });
    assert.deepEqual(renamed?.occupationIds, ['registered-nurse']);
    assert.deepEqual(renamed?.licenses, ['nursing-license']);
  });

  it('a profile stored before ADR 1083 reads as title-based: empty occupations, nothing stated', async () => {
    const old = await db.prisma.discoverProfile.findUniqueOrThrow({ where: { id: profileId } });
    assert.deepEqual(old.occupationIds, []);
    assert.equal(old.experienceYears, null);
    assert.equal(old.hasDegree, null);
    assert.deepEqual(old.licenses, []);
  });
});
