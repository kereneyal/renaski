import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveUserMarkets, type MarketProfile } from './markets';
import { catalogOffers, placeSource, type PlacedRow } from './placement';

const search = (over: Partial<MarketProfile> = {}): MarketProfile => ({ name: 'Main', countries: [], regions: [], workplace: ['ONSITE', 'HYBRID'], residence: null, relocation: 'no', ...over });
const ISRAEL = deriveUserMarkets([search({ residence: 'IL', countries: ['IL'] })]);

const row = (atsType: string, atsToken: string, over: Partial<PlacedRow> = {}): PlacedRow => ({ atsType, atsToken, active: true, watched: false, sourceOrigin: 'system', manualOverride: false, pinned: false, ...over });

describe('placeSource', () => {
  it('keeps every regional row out of the main list for an Israeli office search', () => {
    for (const r of [row('SOLIDJOBS', 'solidjobs'), row('DEVITJOBS', 'germantechjobs.de'), row('DEVITJOBS', 'devitjobs.uk'), row('DOU', 'category=PHP&remote'), row('REMOTEOK', 'remoteok'), row('ADZUNA', 'us')]) {
      assert.equal(placeSource(r, ISRAEL, false).group, 'other', r.atsToken);
    }
  });

  it('shows an Israeli employer under the country lived in, with its reason', () => {
    const p = placeSource(row('GREENHOUSE', 'taboola', { sourceOrigin: 'starter_pack' }), ISRAEL, true);
    assert.equal(p.group, 'residence');
    assert.deepEqual(p.chips, [{ kind: 'manual' }, { kind: 'country', place: 'IL' }]);
  });

  it('names the country of a search apart from the one lived in', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', countries: ['IL', 'DE'] })]);
    const p = placeSource(row('DEVITJOBS', 'germantechjobs.de'), m, false);
    assert.deepEqual([p.group, p.chips], ['searched', [{ kind: 'search', place: 'DE' }]]);
  });

  it('keeps the person\'s source in sight, and says it is outside the searches', () => {
    const p = placeSource(row('SOLIDJOBS', 'solidjobs', { sourceOrigin: 'manual' }), ISRAEL, false);
    assert.deepEqual([p.group, p.chips.map((c) => c.kind)], ['yours', ['manual', 'out_of_scope']]);
  });

  it('treats a row the person switched as theirs, and one of unknown origin too', () => {
    assert.equal(placeSource(row('SOLIDJOBS', 'solidjobs', { manualOverride: true }), ISRAEL, false).group, 'yours');
    assert.equal(placeSource(row('GREENHOUSE', 'x', { sourceOrigin: 'legacy' }), ISRAEL, false).group, 'yours');
  });

  it('sends an unknown system source to review, with its chip', () => {
    const p = placeSource(row('LARAJOBS_RSS', 'larajobs'), ISRAEL, false);
    assert.deepEqual([p.group, p.chips], ['review', [{ kind: 'unverified' }]]);
  });

  it('files a switched-off row with history as historical, and one without as other', () => {
    assert.equal(placeSource(row('SOLIDJOBS', 'solidjobs', { active: false }), ISRAEL, true).group, 'historical');
    assert.equal(placeSource(row('SOLIDJOBS', 'solidjobs', { active: false }), ISRAEL, false).group, 'other');
    assert.equal(placeSource(row('SOLIDJOBS', 'solidjobs', { active: true }), ISRAEL, true).group, 'other');
  });

  it('says why Jobicy is not offered for Israel, and does not say it filters', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', countries: ['IL'], workplace: ['REMOTE'] })]);
    assert.deepEqual(placeSource(row('JOBICY', 'jobicy'), m, false).chips, [{ kind: 'no_geo_filter' }]);
  });

  it('puts a measured worldwide board under worldwide for a remote search', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', countries: ['IL'], workplace: ['REMOTE'] })]);
    const p = placeSource(row('REMOTIVE', 'remotive'), m, false);
    assert.deepEqual([p.group, p.chips], ['worldwide', [{ kind: 'remote_worldwide' }]]);
  });

  it('dedupes two searches into one row with both reasons', () => {
    const m = deriveUserMarkets([search({ name: 'A', residence: 'PL', countries: ['DE'] }), search({ name: 'B', countries: ['PL'] })]);
    const p = placeSource(row('SOLIDJOBS', 'solidjobs'), m, false);
    assert.deepEqual([p.group, p.verdict.profiles], ['residence', ['A', 'B']]);
  });
});

describe('catalogOffers', () => {
  it('recommends the Israeli pack first, and nothing regional in the open', () => {
    const offers = catalogOffers(new Set(), ISRAEL);
    const open = offers.filter((o) => o.group !== 'other');
    assert.deepEqual(open.map((o) => o.key), ['pack:il-product']);
    assert.equal(open[0]?.group, 'residence');
  });

  it('leaves out what is installed and what nobody placed', () => {
    const offers = catalogOffers(new Set(['SOLIDJOBS:solidjobs']), ISRAEL);
    assert.ok(!offers.some((o) => o.key === 'SOLIDJOBS:solidjobs' || o.key === 'LARAJOBS_RSS:larajobs'));
  });

  it('with no place said recommends nothing regional, and asks for one', () => {
    const offers = catalogOffers(new Set(), deriveUserMarkets([search({ workplace: ['REMOTE'] })]));
    assert.ok(offers.every((o) => o.group === 'other'));
    const remotive = offers.find((o) => o.key === 'REMOTIVE:remotive');
    assert.deepEqual(remotive?.chips, [{ kind: 'needs_location' }]);
  });
});
