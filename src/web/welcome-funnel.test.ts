import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { firstSearchFunnel } from './welcome-funnel';

describe('the first search, stage by stage (Windows acceptance ONB-002)', () => {
  it('never calls postings read matches, and says when scoring did not run', () => {
    const f = firstSearchFunnel({ fetched: 120, filterRejected: 100, rejectedTitle: 90, rejectedPlace: 10, duplicate: 0, persisted: 20, classify: false });
    assert.deepEqual([f.fetched, f.passed, f.stored, f.scored, f.matches], [120, 20, 20, null, null]);
    assert.equal(f.emptyBecause, null);
  });

  it('counts scoring and matches when they ran', () => {
    const f = firstSearchFunnel({ fetched: 50, filterRejected: 40, persisted: 10, classified: 8, preFiltered: 2, matched: 3, placeUnverified: 1 });
    assert.deepEqual([f.scored, f.matches, f.placeUnverified], [10, 3, 1]);
  });

  it('a run with no engine is not scored', () => {
    assert.equal(firstSearchFunnel({ fetched: 5, persisted: 5, noAiEngine: 1 }).scored, null);
  });

  it('names why nothing was stored', () => {
    assert.equal(firstSearchFunnel({ fetched: 0 }).emptyBecause?.key, 'qs.zero.noneRead');
    const filtered = firstSearchFunnel({ fetched: 30, filterRejected: 30, rejectedTitle: 30 });
    assert.equal(filtered.emptyBecause?.key, 'qs.zero.allFiltered');
    assert.match(String(filtered.emptyBecause?.params.reasons), /30/);
    assert.equal(firstSearchFunnel({ fetched: 10, filterRejected: 4, duplicate: 6 }).emptyBecause?.key, 'qs.zero.allKnown');
  });
});
