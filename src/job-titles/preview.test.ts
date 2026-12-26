import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FilterProfile } from '../filter';
import { catalogTitle, TITLE_CATALOG_VERSION, variationKey, type CatalogTitle } from './catalog';
import { variationStates } from './gate';
import { previewTitle } from './preview';

const base: FilterProfile = { stackRequired: [], roleTypes: [], stackExclude: [], countries: [], regions: [], workplace: [], onsiteCities: [] };

describe('catalog updates', () => {
  // A later catalog version adds a variation; a search saved at this version has not seen it.
  const real = catalogTitle('director-of-product')!;
  const later: CatalogTitle = { ...real, variations: [...real.variations, { text: 'Product Lead Director', lang: 'en', ambiguous: false, since: TITLE_CATALOG_VERSION + 1 }] };
  const key = variationKey(later.id, 'Product Lead Director');
  const saved = { stackRequired: [], roleTypes: [later.title], titleIds: [later.id], titleMatching: 'strict' as const, titleCatalogVersion: TITLE_CATALOG_VERSION };

  it('never widens a saved search by itself', () => {
    const state = variationStates(later, saved).find((v) => v.key === key)!;
    assert.equal(state.active, false);
    assert.equal(state.isNew, true);
  });

  it('counts a new variation once the person ticks it', () => {
    const state = variationStates(later, { ...saved, titleVariationsOn: [key] }).find((v) => v.key === key)!;
    assert.equal(state.active, true);
    assert.equal(state.isNew, false);
  });
});

describe('previewTitle', () => {
  const strict: FilterProfile = { ...base, roleTypes: ['Director of Product'], titleIds: ['director-of-product'], titleMatching: 'strict', titleCatalogVersion: TITLE_CATALOG_VERSION, stackExclude: ['marketing'] };
  const flexible: FilterProfile = { ...base, roleTypes: ['engineer'], stackRequired: ['payments'] };
  const searches = [
    { id: 1, name: 'Product', active: true, profile: strict },
    { id: 2, name: 'Engineering', active: true, profile: flexible },
  ];

  it('reads each search through the production filter, and keeps a title one of them accepts', () => {
    const p = previewTitle('Product Director, Payments', searches);
    assert.deepEqual(p.rows.map((r) => r.accepted), [true, true]);
    assert.equal(p.rows[0]!.gate.hit?.kind, 'catalog');
    assert.equal(p.rows[1]!.gate.hit?.kind, 'skill');
    assert.equal(p.kept, true);
  });

  it('names what turned a title away: an excluded word, or a skill strict mode ignores', () => {
    const excluded = previewTitle('Director of Product Marketing', searches.slice(0, 1));
    assert.equal(excluded.rows[0]!.accepted, false);
    assert.equal(excluded.kept, false);
    const skill = previewTitle('Payments Analyst', [{ id: 3, name: 'S', active: true, profile: { ...strict, stackRequired: ['payments'] } }]);
    assert.equal(skill.rows[0]!.accepted, false);
    assert.equal(skill.rows[0]!.skillIgnored, 'payments');
  });

  it('answers nothing kept when no search runs', () => {
    assert.equal(previewTitle('Product Director', [{ ...searches[0]!, active: false }]).kept, null);
  });
});
