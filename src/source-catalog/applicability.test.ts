import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSourceApplicability, type Applicability } from './applicability';
import { deriveUserMarkets, type MarketProfile } from './markets';
import { definitionFor, PACK_DEFINITIONS } from './registry';
import { strongEvidence } from './model';

const search = (over: Partial<MarketProfile> = {}): MarketProfile => ({ name: 'Main', countries: [], regions: [], workplace: ['ONSITE', 'HYBRID'], residence: null, relocation: 'no', ...over });

const ISRAEL = search({ residence: 'IL', countries: ['IL'] });
const ISRAEL_REMOTE = search({ residence: 'IL', countries: ['IL'], workplace: ['REMOTE'] });

function status(atsType: string, token: string, ...profiles: MarketProfile[]): Applicability {
  return evaluateSourceApplicability(definitionFor(atsType, token), deriveUserMarkets(profiles)).status;
}

describe('deriveUserMarkets', () => {
  it('keeps the place lived in, the places hunted in and the groups apart', () => {
    const m = deriveUserMarkets([search({ name: 'A', residence: 'IL', countries: ['DE'], regions: ['DACH'] }), search({ name: 'B', countries: ['IL'] })]);
    assert.deepEqual(m.residence, ['IL']);
    assert.deepEqual(m.searched, ['DE']);
    assert.deepEqual(m.regions, ['DACH']);
    assert.deepEqual(m.regionCountries.sort(), ['AT', 'CH']);
    assert.equal(m.hasLocation, true);
  });

  it('never expands WORLDWIDE into every country', () => {
    const m = deriveUserMarkets([search({ regions: ['WORLDWIDE'] })]);
    assert.equal(m.worldwideIntent, true);
    assert.deepEqual([m.searched, m.regionCountries, m.broadCountries], [[], [], []]);
  });

  it('puts the members of a broad group apart from a narrow one', () => {
    const m = deriveUserMarkets([search({ regions: ['EMEA'] })]);
    assert.ok(m.broadCountries.includes('IL'));
    assert.deepEqual(m.regionCountries, []);
  });

  it('says nothing about a market when no search says a place', () => {
    const m = deriveUserMarkets([search({ workplace: ['REMOTE'] })]);
    assert.equal(m.hasLocation, false);
    assert.equal(m.remoteIntent, true);
  });

  it('reads moving and a visa as context, never as a place', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', relocation: 'sponsorship' })]);
    assert.deepEqual([m.relocation, m.sponsorship], [true, true]);
    assert.deepEqual(m.searched, []);
  });

  it('treats an empty workplace list as any arrangement, remote among them', () => {
    assert.equal(deriveUserMarkets([search({ workplace: [] })]).remoteIntent, true);
  });
});

describe('evaluateSourceApplicability', () => {
  const table: [string, string, string, MarketProfile[], Applicability][] = [
    // Israel, in an office.
    ['Polish board', 'SOLIDJOBS', 'solidjobs', [ISRAEL], 'OUT_OF_SCOPE'],
    ['German board', 'DEVITJOBS', 'germantechjobs.de', [ISRAEL], 'OUT_OF_SCOPE'],
    ['British board', 'DEVITJOBS', 'devitjobs.uk', [ISRAEL], 'OUT_OF_SCOPE'],
    ['Ukrainian board', 'DOU', 'category=PHP&remote', [ISRAEL], 'OUT_OF_SCOPE'],
    ['American Adzuna', 'ADZUNA', 'us', [ISRAEL], 'OUT_OF_SCOPE'],
    ['a remote board, for an office search', 'REMOTIVE', 'remotive', [ISRAEL], 'OUT_OF_SCOPE'],
    ['Himalayas, remote only', 'HIMALAYAS', 'himalayas', [ISRAEL], 'OUT_OF_SCOPE'],
    ['an Israeli employer', 'GREENHOUSE', 'similarweb', [ISRAEL], 'RELEVANT'],
    // Israel, remote.
    ['a board measured worldwide', 'REMOTIVE', 'remotive', [ISRAEL_REMOTE], 'RELEVANT'],
    ['a board that only says Remote', 'REMOTEOK', 'remoteok', [ISRAEL_REMOTE], 'POSSIBLY_RELEVANT'],
    ['Himalayas, Israel measured', 'HIMALAYAS', 'himalayas', [ISRAEL_REMOTE], 'RELEVANT'],
    ['Jobicy, which cannot be asked for Israel', 'JOBICY', 'jobicy', [ISRAEL_REMOTE], 'OUT_OF_SCOPE'],
    ['a remote search stays out of a country board', 'DEVITJOBS', 'devitjobs.uk', [ISRAEL_REMOTE], 'OUT_OF_SCOPE'],
    // Two markets, and several searches.
    ['Israel + USA', 'ADZUNA', 'us', [ISRAEL, search({ name: 'US', countries: ['US'] })], 'RELEVANT'],
    ['Israel + Germany', 'DEVITJOBS', 'germantechjobs.de', [ISRAEL, search({ name: 'DE', countries: ['DE'] })], 'RELEVANT'],
    // Residence alone, and search alone.
    ['residence only', 'SOLIDJOBS', 'solidjobs', [search({ residence: 'PL' })], 'RELEVANT'],
    ['countries with no residence', 'SOLIDJOBS', 'solidjobs', [search({ countries: ['PL'] })], 'RELEVANT'],
    // Groups.
    ['DACH reaches Germany', 'DEVITJOBS', 'germantechjobs.de', [search({ regions: ['DACH'] })], 'RELEVANT'],
    ['Nordics reach Sweden', 'JOBTECH', 'occupation-field=apaJ_2ja_LuF', [search({ regions: ['NORDICS'] })], 'RELEVANT'],
    ['CEE reaches Poland', 'SOLIDJOBS', 'solidjobs', [search({ regions: ['CEE'] })], 'RELEVANT'],
    ['UK & Ireland reach the UK', 'DEVITJOBS', 'devitjobs.uk', [search({ regions: ['UK_IE'] })], 'RELEVANT'],
    ['the UK is not in the EU', 'DEVITJOBS', 'devitjobs.uk', [search({ regions: ['EU'] })], 'OUT_OF_SCOPE'],
    ['the UK is in Europe, a broad group', 'DEVITJOBS', 'devitjobs.uk', [search({ regions: ['EUROPE'] })], 'POSSIBLY_RELEVANT'],
    ['the EU is broad', 'SOLIDJOBS', 'solidjobs', [search({ regions: ['EU'] })], 'POSSIBLY_RELEVANT'],
    ['EMEA is broad', 'SOLIDJOBS', 'solidjobs', [search({ regions: ['EMEA'] })], 'POSSIBLY_RELEVANT'],
    // WORLDWIDE.
    ['a worldwide search and a remote board', 'REMOTIVE', 'remotive', [search({ regions: ['WORLDWIDE'], workplace: ['REMOTE'] })], 'RELEVANT'],
    ['a worldwide search and a country board', 'SOLIDJOBS', 'solidjobs', [search({ regions: ['WORLDWIDE'] })], 'POSSIBLY_RELEVANT'],
    // Moving is not a market.
    ['relocation on, country not named', 'SOLIDJOBS', 'solidjobs', [search({ residence: 'IL', relocation: 'yes' })], 'OUT_OF_SCOPE'],
    ['relocation off, country not named', 'SOLIDJOBS', 'solidjobs', [search({ residence: 'IL' })], 'OUT_OF_SCOPE'],
    ['sponsorship, country named', 'ARBEITNOW', 'visa', [search({ residence: 'IL', countries: ['DE'], relocation: 'sponsorship' })], 'RELEVANT'],
    ['sponsorship, country not named', 'ARBEITNOW', 'visa', [search({ residence: 'IL', relocation: 'sponsorship' })], 'OUT_OF_SCOPE'],
    // Nothing said.
    ['no place: a regional board', 'SOLIDJOBS', 'solidjobs', [search({ workplace: ['REMOTE'] })], 'OUT_OF_SCOPE'],
    ['no place: a measured worldwide board', 'REMOTIVE', 'remotive', [search({ workplace: ['REMOTE'] })], 'POSSIBLY_RELEVANT'],
    ['no place: an unproven remote board', 'REMOTEOK', 'remoteok', [search({ workplace: ['REMOTE'] })], 'OUT_OF_SCOPE'],
    // What cannot be judged.
    ['a stack board', 'LARAJOBS_RSS', 'larajobs', [ISRAEL_REMOTE], 'UNKNOWN'],
    ['an employer nobody placed', 'GREENHOUSE', 'some-company', [ISRAEL], 'UNKNOWN'],
    ['a type nobody listed', 'HN_HIRING', 'hn', [ISRAEL], 'UNKNOWN'],
    ['the person\'s own feed', 'FEED', 'https://example.com/feed', [ISRAEL], 'RELEVANT'],
    // One adapter, two markets.
    ['Adzuna, one token', 'ADZUNA', 'de', [search({ countries: ['DE'] })], 'RELEVANT'],
    ['Adzuna, the other token', 'ADZUNA', 'pl', [search({ countries: ['DE'] })], 'OUT_OF_SCOPE'],
    ['Djinni in Ukraine', 'DJINNI', 'primary_keyword=PHP&region=UKR', [search({ countries: ['UA'] })], 'RELEVANT'],
    ['Djinni, a filter no one measured', 'DJINNI', 'primary_keyword=PHP&region=EUR', [search({ countries: ['UA'] })], 'UNKNOWN'],
  ];
  for (const [title, atsType, token, profiles, expected] of table) {
    it(title, () => assert.equal(status(atsType, token, ...profiles), expected));
  }

  it('does not read Europe as reaching Israel', () => {
    assert.equal(evaluateSourceApplicability(PACK_DEFINITIONS['eu-product']!, deriveUserMarkets([ISRAEL])).status, 'OUT_OF_SCOPE');
  });

  it('never auto-enables a source on anything less than strong evidence', () => {
    const unproven = evaluateSourceApplicability(definitionFor('REMOTEOK', 'remoteok'), deriveUserMarkets([ISRAEL_REMOTE]));
    assert.equal(unproven.autoEnable, false);
    assert.equal(evaluateSourceApplicability(definitionFor('LARAJOBS_RSS', 'larajobs'), deriveUserMarkets([ISRAEL_REMOTE])).autoEnable, false);
    assert.equal(evaluateSourceApplicability(definitionFor('REMOTIVE', 'remotive'), deriveUserMarkets([ISRAEL_REMOTE])).autoEnable, true);
  });

  it('never auto-enables through a broad group', () => {
    assert.equal(evaluateSourceApplicability(definitionFor('SOLIDJOBS', 'solidjobs'), deriveUserMarkets([search({ regions: ['EMEA'] })])).autoEnable, false);
  });

  it('never auto-enables a keyed source', () => {
    const v = evaluateSourceApplicability(definitionFor('ADZUNA', 'de'), deriveUserMarkets([search({ countries: ['DE'] })]));
    assert.deepEqual([v.status, v.autoEnable], ['RELEVANT', false]);
  });

  it('names the searches behind a match once each', () => {
    const v = evaluateSourceApplicability(definitionFor('SOLIDJOBS', 'solidjobs'), deriveUserMarkets([search({ name: 'One', countries: ['PL'] }), search({ name: 'Two', countries: ['PL'] }), search({ name: 'Three', countries: ['DE'] })]));
    assert.deepEqual(v.countries, ['PL']);
    assert.deepEqual(v.profiles, ['One', 'Two']);
    assert.deepEqual(v.reasons, ['searched']);
  });

  it('says moving was considered and is no market', () => {
    const v = evaluateSourceApplicability(definitionFor('SOLIDJOBS', 'solidjobs'), deriveUserMarkets([search({ residence: 'IL', relocation: 'yes' })]));
    assert.ok(v.reasons.includes('relocation_not_a_market'));
  });
});

describe('the registry', () => {
  it('claims a worldwide reach only on a measured row, and carries the date of the reading', () => {
    const def = definitionFor('REMOTIVE', 'remotive');
    assert.ok(strongEvidence(def));
    assert.equal(def.lastVerifiedAt, '2026-11-07');
    assert.equal(definitionFor('REMOTEOK', 'remoteok').evidence, 'inferred');
  });

  it('never infers a market from a name', () => {
    assert.equal(definitionFor('FEED', 'https://example.com/israel-jobs').coverage, 'USER_SUPPLIED');
    assert.equal(definitionFor('GREENHOUSE', 'israel-tech').coverage, 'EMPLOYER_BOARD');
    assert.deepEqual(definitionFor('GREENHOUSE', 'israel-tech').countries, []);
  });

  it('gives a pack board its segment\'s market', () => {
    assert.deepEqual(definitionFor('GREENHOUSE', 'taboola').countries, ['IL']);
    assert.equal(definitionFor('GREENHOUSE', 'taboola').coverage, 'EMPLOYER_BOARD');
  });
});
