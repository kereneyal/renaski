import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { seniorityForPrompt, seniorityPreference } from './seniority-preference';

describe('seniorityPreference (D5: no level is chosen for the person)', () => {
  it('ticked levels win, as the person wrote them', () => {
    const pref = seniorityPreference({ seniority: ['junior', 'mid'], titleIds: ['director-of-product'] });
    assert.deepEqual(pref, { kind: 'ticked', levels: ['junior', 'mid'] });
    assert.equal(seniorityForPrompt(pref, 'any'), 'junior / mid');
  });

  it('with none ticked, the picked titles give the levels, in rank order, and say so', () => {
    const pref = seniorityPreference({ seniority: [], titleIds: ['vp-product', 'director-of-product', 'head-of-product'] });
    assert.deepEqual(pref, { kind: 'titles', levels: ['director', 'head', 'vp'] });
    assert.match(seniorityForPrompt(pref, 'any'), /^director \/ head \/ vp \(the levels of the job titles/);
  });

  it('with neither, there is no preference: never mid-to-senior', () => {
    for (const profile of [{ seniority: [], titleIds: [] }, { seniority: [], titleIds: null }, { seniority: [], titleIds: ['no-such-title'] }]) {
      const pref = seniorityPreference(profile);
      assert.deepEqual(pref, { kind: 'none' });
      assert.equal(seniorityForPrompt(pref, 'any level (no preference given)'), 'any level (no preference given)');
    }
  });
});
