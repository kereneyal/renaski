import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mayScoreAutomatically, noScoringReason } from './scoring-decision';

describe('automatic AI scoring is its own decision (ADR 1079)', () => {
  it('scores only with search on, automatic scoring on and an engine ready', () => {
    assert.equal(noScoringReason({ fetchingEnabled: true, autoScoring: true, engineReady: true }), null);
  });

  it('switching search on does not by itself score', () => {
    assert.equal(noScoringReason({ fetchingEnabled: true, autoScoring: false, engineReady: true }), 'auto-scoring-off');
    assert.equal(mayScoreAutomatically({ fetchingEnabled: true, autoScoring: false }), false);
  });

  it('connecting an engine does not by itself score', () => {
    assert.equal(noScoringReason({ fetchingEnabled: false, autoScoring: false, engineReady: true }), 'paused');
  });

  it('a paused search and a missing engine say so first', () => {
    assert.equal(noScoringReason({ fetchingEnabled: false, autoScoring: true, engineReady: true }), 'paused');
    assert.equal(noScoringReason({ fetchingEnabled: true, autoScoring: true, engineReady: false }), 'no-engine');
  });
});
