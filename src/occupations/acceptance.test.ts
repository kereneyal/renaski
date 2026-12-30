import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SYNTHETIC_POSTINGS } from './fixtures/synthetic-postings';
import { qualityFlags } from './quality';
import { analysePosting, judgePosting, searchPostings, type SeekerQuery } from './search';

/*
 * Acceptance scenarios for universal discovery, on SYNTHETIC postings only
 * (fixtures/synthetic-postings.ts). Every scenario runs with no AI engine,
 * no network and no database: the classifier and the filters are code.
 */

const ANALYSED = SYNTHETIC_POSTINGS.map((p) => analysePosting(p));
const found = (q: SeekerQuery) => searchPostings(ANALYSED, q).map((a) => a.posting.id).sort();

interface Scenario {
  name: string;
  query: SeekerQuery;
  mustFind: string[];
  mustNotFind: string[];
}

const SCENARIOS: Scenario[] = [
  { name: 'VP Product', query: { occupations: ['vp-product', 'product-director'] }, mustFind: ['s-vp-product'], mustNotFind: ['s-cashier-he', 's-pm-he'] },
  { name: 'Registered Nurse', query: { occupations: ['registered-nurse'] }, mustFind: ['s-rn-he', 's-rn-en'], mustNotFind: ['s-caregiver', 's-sw-eng'] },
  { name: 'Truck Driver', query: { occupations: ['truck-driver'], licensesHeld: ['driving-license-c'] }, mustFind: ['s-truck-he', 's-truck-en'], mustNotFind: ['s-forklift', 's-multi'] },
  { name: 'Retail Cashier', query: { occupations: ['cashier'] }, mustFind: ['s-cashier-he', 's-cashier-en'], mustNotFind: ['s-bookkeeper'] },
  { name: 'Elementary School Teacher', query: { occupations: ['elementary-teacher'] }, mustFind: ['s-teacher-he', 's-teacher-en'], mustNotFind: ['s-assistant-kg'] },
  { name: 'Accountant', query: { families: ['finance'] }, mustFind: ['s-accountant', 's-bookkeeper'], mustNotFind: ['s-cashier-he'] },
  { name: 'Electrical Technician', query: { occupations: ['electrical-technician', 'electrician'] }, mustFind: ['s-elec-tech', 's-electrician-he'], mustNotFind: ['s-sw-eng'] },
  { name: 'Warehouse Worker', query: { families: ['logistics'], noExperience: true }, mustFind: ['s-warehouse-he', 's-warehouse-en'], mustNotFind: ['s-forklift', 's-truck-he'] },
  {
    name: 'Student seeking part-time work',
    query: { employmentTypes: ['part-time'], noExperience: true, noDegree: true },
    mustFind: ['s-cashier-he', 's-cashier-en', 's-csr-he', 's-waiter', 's-assistant-kg'],
    mustNotFind: ['s-teacher-he', 's-rn-he', 's-vp-product'],
  },
  {
    name: 'First job, no experience, no degree',
    query: { noExperience: true, noDegree: true },
    mustFind: ['s-cashier-he', 's-warehouse-he', 's-production', 's-housekeeper', 's-caregiver'],
    mustNotFind: ['s-teacher-he', 's-accountant', 's-truck-he', 's-vp-product', 's-sw-eng'],
  },
  {
    name: 'Career changer into healthcare care work',
    query: { families: ['healthcare'], noExperience: true, noDegree: true },
    mustFind: ['s-caregiver'],
    mustNotFind: ['s-rn-he', 's-sw-eng'],
  },
  { name: 'Administrative Assistant', query: { occupations: ['administrative-assistant'] }, mustFind: ['s-admin-he', 's-admin-en'], mustNotFind: ['s-hotel'] },
  { name: 'Public-sector candidate', query: { families: ['public-sector'] }, mustFind: ['s-public-he', 's-social-worker'], mustNotFind: ['s-sw-eng'] },
  {
    name: 'Hospitality worker, no night shifts',
    query: { families: ['hospitality'], noNightShifts: true },
    mustFind: ['s-waiter', 's-housekeeper'],
    mustNotFind: ['s-hotel', 's-cashier-he'],
  },
];

for (const s of SCENARIOS) {
  test(`acceptance: ${s.name}`, () => {
    const ids = found(s.query);
    for (const id of s.mustFind) assert.ok(ids.includes(id), `${s.name} should find ${id}; found ${ids.join(', ')}`);
    for (const id of s.mustNotFind) assert.ok(!ids.includes(id), `${s.name} should not find ${id}`);
  });
}

test('acceptance: the existing product and high-tech searches still work', () => {
  assert.deepEqual(found({ families: ['product'] }), ['s-pm-he', 's-vp-product']);
  assert.deepEqual(found({ families: ['technology'] }), ['s-sw-eng']);
  assert.deepEqual(found({ text: 'Backend Engineer' }), ['s-sw-eng']);
});

test('acceptance: a missing degree never refuses a posting that does not ask for one', () => {
  for (const a of ANALYSED) {
    const v = judgePosting(a, { noDegree: true });
    assert.equal(v.included, a.requirements.degree !== 'required', a.posting.id);
  }
});

test('acceptance: an unclassified posting is not forced into a family', () => {
  const vague = ANALYSED.find((a) => a.posting.id === 's-vague')!;
  assert.equal(vague.classification.status, 'unknown');
  assert.deepEqual(judgePosting(vague, { families: ['retail'] }).refusals, ['unclassified']);
});

test('acceptance: no-experience matches say whether the posting stated it', () => {
  const stated = judgePosting(ANALYSED.find((a) => a.posting.id === 's-cashier-en')!, { noExperience: true });
  assert.ok(stated.reasons.includes('no-experience-stated'));
  const inferred = judgePosting(ANALYSED.find((a) => a.posting.id === 's-housekeeper')!, { noExperience: true });
  assert.ok(inferred.reasons.includes('no-experience-stated') || inferred.reasons.includes('no-experience-inferred'));
});

test('quality: missing fields are flagged, never filled', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  const multi = ANALYSED.find((a) => a.posting.id === 's-multi')!;
  const flags = qualityFlags(multi, { employer: null, location: '', applyUrl: 'facebook group post', lastVerifiedAt: null }, now);
  assert.deepEqual(
    flags.sort(),
    ['invalid-apply-url', 'missing-description', 'missing-employer', 'missing-location', 'multi-vacancy', 'unverified-availability'].sort(),
  );
  const vague = ANALYSED.find((a) => a.posting.id === 's-vague')!;
  assert.ok(qualityFlags(vague, { employer: 'X', location: 'Haifa', applyUrl: 'https://example.test/job', lastVerifiedAt: now }, now).includes('unclassified'));
  const clean = ANALYSED.find((a) => a.posting.id === 's-rn-en')!;
  assert.deepEqual(qualityFlags(clean, { employer: 'Synthetic Hospital', location: 'Haifa', applyUrl: 'https://example.test/rn', lastVerifiedAt: now }, now), []);
});
