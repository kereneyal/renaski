import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isDismissReason,
  transitionListingLiveness,
  transitionResultState,
  type DiscoverResultSnapshot,
  type ListingLivenessSnapshot,
} from './lifecycle';

describe('transitionResultState', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  const initial: DiscoverResultSnapshot = {
    state: 'NEW',
    dismissReason: null,
    seenAt: null,
    savedAt: null,
    dismissedAt: null,
  };

  it('transitions NEW -> SEEN -> DISMISSED -> SEEN (on restore) -> SAVED', () => {
    const seen = transitionResultState(initial, { type: 'mark_seen' }, now);
    assert.equal(seen.state, 'SEEN');
    assert.equal(seen.seenAt?.toISOString(), now.toISOString());

    const dismissed = transitionResultState(seen, { type: 'dismiss', reason: 'wrong_seniority' }, now);
    assert.equal(dismissed.state, 'DISMISSED');
    assert.equal(dismissed.dismissReason, 'wrong_seniority');
    assert.equal(dismissed.dismissedAt?.toISOString(), now.toISOString());

    // Re-discovery never overwrites DISMISSED
    const rediscovered = transitionResultState(dismissed, { type: 'rediscovered' }, now);
    assert.equal(rediscovered.state, 'DISMISSED');
    assert.equal(rediscovered.dismissReason, 'wrong_seniority');

    // Restore returns to SEEN and clears dismissReason
    const restored = transitionResultState(dismissed, { type: 'restore' }, now);
    assert.equal(restored.state, 'SEEN');
    assert.equal(restored.dismissReason, null);
    assert.equal(restored.dismissedAt, null);

    // Save to pipeline transitions to SAVED
    const saved = transitionResultState(restored, { type: 'save_to_pipeline' }, now);
    assert.equal(saved.state, 'SAVED');
    assert.equal(saved.savedAt?.toISOString(), now.toISOString());

    // SAVED is never overwritten by mark_seen, dismiss, or rediscovered
    assert.equal(transitionResultState(saved, { type: 'mark_seen' }, now).state, 'SAVED');
    assert.equal(transitionResultState(saved, { type: 'dismiss', reason: 'other' }, now).state, 'SAVED');
    assert.equal(transitionResultState(saved, { type: 'rediscovered' }, now).state, 'SAVED');
  });

  it('validates structured dismiss reasons', () => {
    assert.equal(isDismissReason('wrong_role'), true);
    assert.equal(isDismissReason('location'), true);
    assert.equal(isDismissReason('missing_requirement'), true);
    assert.equal(isDismissReason('already_applied'), true);
    assert.equal(isDismissReason('invalid_reason'), false);
  });
});

describe('transitionListingLiveness', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  const active: ListingLivenessSnapshot = {
    lifecycle: 'active',
    consecutiveMisses: 0,
    staleAt: null,
    closedAt: null,
  };

  it('never increments consecutiveMisses when a source check fails or is partial', () => {
    const afterFail = transitionListingLiveness(active, { kind: 'source_failed_or_partial' }, now);
    assert.deepEqual(afterFail, active);
  });

  it('marks stale after 1 full-board miss, closed after 3, and active again when re-seen', () => {
    const miss1 = transitionListingLiveness(active, { kind: 'absent_on_full_board_ok' }, now);
    assert.equal(miss1.lifecycle, 'stale');
    assert.equal(miss1.consecutiveMisses, 1);
    assert.equal(miss1.staleAt?.toISOString(), now.toISOString());

    const miss2 = transitionListingLiveness(miss1, { kind: 'absent_on_full_board_ok' }, now);
    assert.equal(miss2.lifecycle, 'stale');
    assert.equal(miss2.consecutiveMisses, 2);

    const miss3 = transitionListingLiveness(miss2, { kind: 'absent_on_full_board_ok' }, now);
    assert.equal(miss3.lifecycle, 'closed');
    assert.equal(miss3.consecutiveMisses, 3);
    assert.equal(miss3.closedAt?.toISOString(), now.toISOString());

    const reseen = transitionListingLiveness(miss3, { kind: 'present' }, now);
    assert.equal(reseen.lifecycle, 'active');
    assert.equal(reseen.consecutiveMisses, 0);
    assert.equal(reseen.staleAt, null);
    assert.equal(reseen.closedAt, null);
  });
});
