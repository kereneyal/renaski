import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardsForSearches, searchFamilies, type MeasuredBoard } from './board-suggest';

const board = (name: string, segment: string, markets: MeasuredBoard['markets'], worldwide = 0): MeasuredBoard => ({
  name, segment, atsType: 'GREENHOUSE', atsToken: name.toLowerCase(), markets, worldwide, checkedAt: '2026-12-24',
});

const CATALOG: MeasuredBoard[] = [
  board('UsOnly', 'us-product', [{ country: 'US', roles: 40, remote: 10 }]),
  board('TelAvivOffice', 'us-product', [{ country: 'US', roles: 30, remote: 5 }, { country: 'IL', roles: 6, remote: 0 }]),
  board('IlRemote', 'il-product', [{ country: 'IL', roles: 4, remote: 3 }]),
  board('Anywhere', 'remote-first', [], 7),
  board('Unmeasured', 'us-product', undefined),
];

const search = (name: string, over: Partial<{ countries: string[]; regions: string[]; workplace: string[]; residence: string | null }>) => ({
  name, countries: [], regions: [], workplace: [], residence: null, ...over,
});

const names = (r: ReturnType<typeof boardsForSearches>) => r.map((s) => s.board.name);

test('a search in Israel gets a US company that places roles in Israel, never a US-only board', () => {
  const r = boardsForSearches([search('IL', { countries: ['IL'], workplace: ['ONSITE', 'HYBRID'] })], CATALOG, { tracked: new Set() });
  assert.deepEqual(names(r), ['TelAvivOffice', 'IlRemote']);
  assert.deepEqual(r[0]!.reasons, [{ kind: 'roles_in', country: 'IL', roles: 6, remote: 0 }]);
  assert.equal(r[0]!.countries, 2);
});

test('a remote-only search counts remote roles in its country and worldwide ones, nothing else', () => {
  const r = boardsForSearches([search('IL remote', { residence: 'IL', workplace: ['REMOTE'] })], CATALOG, { tracked: new Set() });
  assert.deepEqual(names(r), ['Anywhere', 'IlRemote']);
  assert.deepEqual(r.find((s) => s.board.name === 'IlRemote')?.reasons, [{ kind: 'remote_in', country: 'IL', remote: 3 }]);
  assert.deepEqual(r.find((s) => s.board.name === 'Anywhere')?.reasons, [{ kind: 'remote_worldwide', roles: 7 }]);
});

test('"Remote · United States" is not open to someone in Israel', () => {
  const r = boardsForSearches([search('IL remote', { residence: 'IL', workplace: ['REMOTE'] })], CATALOG, { tracked: new Set() });
  assert.ok(!names(r).includes('UsOnly'));
});

test('an on-site search is not offered worldwide-remote boards', () => {
  const r = boardsForSearches([search('US onsite', { countries: ['US'], workplace: ['ONSITE'] })], CATALOG, { tracked: new Set() });
  assert.deepEqual(names(r), ['UsOnly', 'TelAvivOffice']);
});

test('two searches: reasons merge, each search is named once, the order is by postings', () => {
  const r = boardsForSearches(
    [search('US', { countries: ['US'] }), search('IL', { countries: ['IL'] })],
    CATALOG,
    { tracked: new Set() },
  );
  const tlv = r.find((s) => s.board.name === 'TelAvivOffice');
  assert.deepEqual(tlv?.searches, ['US', 'IL']);
  assert.equal(tlv?.reasons.length, 2);
  assert.equal(names(r)[0], 'UsOnly');
});

test('a search with no place gets nothing: no market is guessed', () => {
  assert.deepEqual(boardsForSearches([search('blank', {})], CATALOG, { tracked: new Set() }), []);
});

test('tracked boards, offered packs and the limit are respected', () => {
  const r = boardsForSearches([search('US', { countries: ['US'] })], CATALOG, {
    tracked: new Set(['GREENHOUSE:usonly']),
    offeredPacks: new Set(['il-product']),
    limit: 1,
  });
  assert.deepEqual(names(r), ['TelAvivOffice']);
});

test('an unmeasured board is never offered', () => {
  const r = boardsForSearches([search('US', { countries: ['US'] })], CATALOG, { tracked: new Set() });
  assert.ok(!names(r).includes('Unmeasured'));
});

const FAMILY_CATALOG: MeasuredBoard[] = [
  { ...board('Mixed', 'us-product', [{ country: 'IL', roles: 9, remote: 2, families: { engineering: 7, sales: 2 }, remoteFamilies: { engineering: 2 } }], 3), worldwideFamilies: { engineering: 3 } },
  board('SalesOnly', 'us-product', [{ country: 'IL', roles: 4, remote: 0, families: { sales: 4 } }]),
];

test('a search with catalog titles counts only its families, and names them', () => {
  const engineer = { ...search('IL eng', { countries: ['IL'] }), titleIds: ['senior-backend-engineer'] };
  const r = boardsForSearches([engineer], FAMILY_CATALOG, { tracked: new Set() });
  assert.deepEqual(names(r), ['Mixed']);
  assert.deepEqual(r[0]!.reasons, [
    { kind: 'roles_in', country: 'IL', roles: 7, remote: 2, families: ['engineering'] },
    { kind: 'remote_worldwide', roles: 3, families: ['engineering'] },
  ]);
});

test('a search without catalog titles is read by place alone, as before', () => {
  const r = boardsForSearches([search('IL', { countries: ['IL'] })], FAMILY_CATALOG, { tracked: new Set() });
  assert.deepEqual(names(r), ['Mixed', 'SalesOnly']);
  assert.equal(r[0]!.reasons[0]!.kind === 'roles_in' && r[0]!.reasons[0]!.roles, 9);
});

test('searchFamilies reads each picked title once, unknown ids ignored', () => {
  assert.deepEqual(searchFamilies({ titleIds: ['senior-backend-engineer', 'staff-software-engineer', 'no-such-title', 'account-executive'] }), ['engineering', 'sales']);
  assert.deepEqual(searchFamilies({ titleIds: null }), []);
});

test('a search that names only Europe hunts in every European country', () => {
  const europe = [
    board('BerlinOffice', 'eu-product', [{ country: 'DE', roles: 12, remote: 2 }]),
    board('LisbonOffice', 'eu-product', [{ country: 'PT', roles: 5, remote: 0 }]),
    ...CATALOG,
  ];
  const onlyEurope = boardsForSearches([search('EU', { regions: ['EUROPE'], workplace: ['ONSITE'] })], europe, { tracked: new Set() });
  assert.deepEqual(names(onlyEurope), ['BerlinOffice', 'LisbonOffice']);
  const withCountry = boardsForSearches(
    [search('PT + Europe', { countries: ['PT'], regions: ['EUROPE'], workplace: ['ONSITE'] })],
    europe,
    { tracked: new Set() },
  );
  assert.deepEqual(names(withCountry), ['LisbonOffice'], 'a named country keeps the broad group out, as before');
});
