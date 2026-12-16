import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { opportunityScoreNarrowing, opportunityViewWhere, parseOpportunityView, resolveOpportunityProfile, showProfileSelection } from './opportunity-view';

describe('Opportunities relevance views', () => {
  it('selects and keeps visible the sole/current active profile by default', () => {
    assert.equal(resolveOpportunityProfile(undefined, false, 7), 7);
    assert.equal(showProfileSelection(1), true);
  });

  it('preserves explicit profile choices and leaves legacy status links unscoped', () => {
    assert.equal(resolveOpportunityProfile(9, false, 7), 9);
    assert.equal(resolveOpportunityProfile('all', false, 7), null);
    assert.equal(resolveOpportunityProfile(undefined, true, 7), null);
  });

  it('uses the sole/current active profile and its fit floor for default matches', () => {
    assert.deepEqual(opportunityViewWhere({ view: 'matches', explicitStatus: false, profileId: 7, minFitScore: 72 }), {
      AND: [
        { scores: { some: { profileId: 7, fitScore: { gte: 72 } } } },
        { NOT: { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } } },
      ],
    });
  });

  it('keeps unscored and Market & Comp Sync rows out of default matches', () => {
    const where = opportunityViewWhere({ view: 'matches', explicitStatus: false, profileId: null, minFitScore: 0 });
    assert.deepEqual(where, {
      AND: [
        { fitScore: { not: null } },
        { NOT: { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } } },
      ],
    });
  });

  it('applies an explicit fit floor when all profiles are shown', () => {
    assert.deepEqual(opportunityViewWhere({ view: 'matches', explicitStatus: false, profileId: null, minFitScore: 60 }), {
      AND: [
        { fitScore: { gte: 60 } },
        { NOT: { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } } },
      ],
    });
  });

  it('puts unscored and Market & Comp Sync rows in Unreviewed', () => {
    assert.deepEqual(opportunityViewWhere({ view: 'unreviewed', explicitStatus: false, profileId: 7, minFitScore: 72 }), {
      OR: [
        { fitScore: null },
        { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } },
      ],
    });
  });

  it('does not narrow explicit SAVED or APPLIED status links', () => {
    for (const view of ['matches', 'unreviewed'] as const) {
      assert.equal(opportunityViewWhere({ view, explicitStatus: true, profileId: 7, minFitScore: 72 }), null);
    }
  });

  for (const status of ['SAVED', 'APPLIED'] as const) {
    it(`keeps an unscored ${status} row visible with numeric profile and minFit queries`, () => {
      const plan = opportunityScoreNarrowing({
        bypassProfileFit: true,
        explicitStatus: true,
        view: 'matches',
        profileId: 7,
        minFitScore: 90,
        openOnly: false,
      });
      assert.deepEqual(plan, {});
    });
  }

  it('does not lift profile and fit narrowing for other explicit statuses', () => {
    assert.deepEqual(opportunityScoreNarrowing({
      bypassProfileFit: false,
      explicitStatus: true,
      view: 'matches',
      profileId: 7,
      minFitScore: 90,
      openOnly: false,
    }), { scores: { some: { profileId: 7, fitScore: { gte: 90 } } } });
  });

  it('keeps unknown and legacy view queries on the default matches view', () => {
    assert.equal(parseOpportunityView(undefined), 'matches');
    assert.equal(parseOpportunityView('anything-old'), 'matches');
    assert.equal(parseOpportunityView('unreviewed'), 'unreviewed');
  });
});
