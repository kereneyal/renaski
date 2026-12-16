import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INBOX_STATES, REFRESH_COOLDOWN_MS, countByState, isRefreshStale, nextInboxState } from './inbox';

test('the four dispositions are exactly these', () => {
  assert.deepEqual([...INBOX_STATES], ['new', 'reviewed', 'linked', 'dismissed']);
});

test('reviewing lifts new to reviewed but never demotes linked', () => {
  assert.equal(nextInboxState('new', 'reviewed', false), 'reviewed');
  assert.equal(nextInboxState('dismissed', 'reviewed', false), 'reviewed');
  assert.equal(nextInboxState('linked', 'reviewed', true), 'linked');
});

test('linking always wins and dismissing always wins', () => {
  assert.equal(nextInboxState('new', 'linked', true), 'linked');
  assert.equal(nextInboxState('reviewed', 'linked', true), 'linked');
  assert.equal(nextInboxState('linked', 'dismissed', true), 'dismissed');
});

test('restoring returns a once-linked item to linked, else to new', () => {
  assert.equal(nextInboxState('dismissed', 'restored', true), 'linked');
  assert.equal(nextInboxState('dismissed', 'restored', false), 'new');
  assert.equal(nextInboxState('new', 'restored', false), 'new'); // restoring a non-dismissed item is a no-op
});

test('refresh is stale when never refreshed or older than the cooldown', () => {
  const now = new Date('2026-02-10T12:00:00Z');
  assert.equal(isRefreshStale(null, now), true);
  assert.equal(isRefreshStale(new Date(now.getTime() - REFRESH_COOLDOWN_MS - 1), now), true);
  assert.equal(isRefreshStale(new Date(now.getTime() - REFRESH_COOLDOWN_MS + 1), now), false);
  assert.equal(isRefreshStale(new Date(now.getTime() - 1000), now), false);
});

test('countByState tallies each disposition', () => {
  assert.deepEqual(countByState(['new', 'new', 'linked', 'dismissed']), { new: 2, reviewed: 0, linked: 1, dismissed: 1 });
  assert.deepEqual(countByState([]), { new: 0, reviewed: 0, linked: 0, dismissed: 0 });
});
