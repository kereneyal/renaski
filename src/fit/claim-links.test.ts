import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimsFor, linkedClaimIds, withClaimLinks, type LinkableClaim, type SearchTerms } from './claim-links';
import { DEFAULT_FIT_WEIGHTS, readBreakdown, weightedFit, type ModelDimensions } from './weighted';

const CLAIMS: LinkableClaim[] = [
  { id: 3, type: 'experience', canonicalText: 'Built the payments API in Node.js and TypeScript at Alpha Bank, 2019–2024.', skills: ['Node.js', 'TypeScript'], role: 'Senior Backend Engineer', employer: 'Alpha Bank' },
  { id: 7, type: 'skill', canonicalText: 'PostgreSQL schema design and tuning.', skills: ['PostgreSQL'], role: null, employer: null },
  { id: 9, type: 'achievement', canonicalText: 'Cut checkout latency by 40% for 1,200 merchants.', skills: [], role: null, employer: 'Beta Retail' },
  { id: 12, type: 'project', canonicalText: 'A Java batch job, maintained.', skills: ['Java'], role: 'Platform Engineer', employer: null },
];

const SEARCH: SearchTerms = { stackRequired: ['Node.js', 'TypeScript', 'Go'], stackNiceToHave: ['Kafka', 'PostgreSQL'] };

test('must-haves link the claims that name each term the quote names, and list the ones no claim backs', () => {
  const r = claimsFor('requirements', '5+ years with Node.js, TypeScript and Go in production', SEARCH, CLAIMS);
  assert.deepEqual(r.claimIds, [3]);
  assert.deepEqual(r.unbacked, ['Go']);
});

test('the skills dimension reads the nice-to-haves too', () => {
  const r = claimsFor('skills', 'Kafka and PostgreSQL are a plus', SEARCH, CLAIMS);
  assert.deepEqual(r.claimIds, [7]);
  assert.deepEqual(r.unbacked, ['Kafka']);
});

test('a quote that names none of the search’s terms still links a claim whose skills it names', () => {
  assert.deepEqual(claimsFor('skills', 'You know Java well', SEARCH, CLAIMS), { claimIds: [12], unbacked: [] });
});

test('a whole word only: "Go" is not in "Google", "Java" is not in "JavaScript"', () => {
  assert.deepEqual(claimsFor('requirements', 'Google Cloud experience', SEARCH, CLAIMS).unbacked, []);
  assert.deepEqual(claimsFor('skills', 'JavaScript in the browser', SEARCH, CLAIMS).claimIds, []);
});

test('the role links a role whose own words the quote names, never on "Senior" or "Engineer" alone', () => {
  assert.deepEqual(claimsFor('role', 'Senior Backend Engineer, payments', SEARCH, CLAIMS).claimIds, [3]);
  assert.deepEqual(claimsFor('role', 'Platform team lead', SEARCH, CLAIMS).claimIds, [12]);
  assert.deepEqual(claimsFor('role', 'Senior Designer', SEARCH, CLAIMS).claimIds, []);
});

test('the field links a career in the same sector', () => {
  assert.deepEqual(claimsFor('domain', 'payments infrastructure for European banks', SEARCH, CLAIMS).claimIds, [3]);
  assert.deepEqual(claimsFor('domain', 'a healthcare startup', SEARCH, CLAIMS).claimIds, []);
});

test('no quote, no claim; preferences and freshness stand on the row, not on a claim', () => {
  assert.deepEqual(claimsFor('requirements', null, SEARCH, CLAIMS), { claimIds: [], unbacked: [] });
  assert.deepEqual(claimsFor('preferences', 'anything', SEARCH, CLAIMS), { claimIds: [], unbacked: [] });
});

const DIMS: ModelDimensions = {
  requirements: { grade: 'strong', quote: '5+ years with Node.js and TypeScript in production' },
  role: { grade: 'strong', quote: 'Senior Backend Engineer' },
  skills: { grade: 'partial', quote: 'Kafka is a plus' },
  domain: { grade: 'weak', quote: 'payments infrastructure for European banks' },
};
const NOW = new Date('2026-10-22T12:00:00Z');
const FACTS = { locationMatch: true, salaryUsd: null, minSalaryUsd: 0, postedAt: NOW, dated: true, warm: false, now: NOW };

test('the links ride on the breakdown, never move the score, and read back from the stored column', () => {
  const plain = weightedFit(DIMS, FACTS, DEFAULT_FIT_WEIGHTS, 80);
  const linked = withClaimLinks(plain, SEARCH, CLAIMS);
  assert.equal(linked.score, plain.score);
  assert.equal(linked.claimsRead, 4);
  assert.deepEqual(linkedClaimIds(linked), [3]);
  assert.deepEqual(linked.dimensions.find((d) => d.dimension === 'skills')?.unbacked, ['Kafka']);
  const back = readBreakdown(JSON.parse(JSON.stringify(linked)));
  assert.deepEqual(back?.dimensions.find((d) => d.dimension === 'requirements')?.claimIds, [3]);
  assert.equal(back?.claimsRead, 4);
});

test('a breakdown stored before the links reads back with none', () => {
  const back = readBreakdown(JSON.parse(JSON.stringify(weightedFit(DIMS, FACTS, DEFAULT_FIT_WEIGHTS, 80))));
  assert.equal(back?.claimsRead, undefined);
  assert.equal(back?.dimensions[0]?.claimIds, undefined);
  assert.deepEqual(linkedClaimIds(back!), []);
});
