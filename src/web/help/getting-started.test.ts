import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gettingStartedItems, startProgress, type StartState } from './getting-started';

const none: StartState = { aiConfigured: false, profileReady: false, placeSet: false, jobsFetched: false, matchesReviewed: false, setupComplete: false };

test('each checklist item reflects its own feature-state signal', () => {
  const items = gettingStartedItems({ ...none, profileReady: true, jobsFetched: true });
  assert.equal(items.find((i) => i.key === 'profile')?.done, true);
  assert.equal(items.find((i) => i.key === 'fetch')?.done, true);
  assert.equal(items.find((i) => i.key === 'ai')?.done, false);
  assert.ok(items.every((i) => i.href.startsWith('/')));
});

test('progress counts done items', () => {
  assert.deepEqual(startProgress(gettingStartedItems(none)), { done: 0, total: 5, percent: 0, complete: false });
  const all: StartState = { aiConfigured: true, profileReady: true, placeSet: true, jobsFetched: true, matchesReviewed: true, setupComplete: true };
  assert.deepEqual(startProgress(gettingStartedItems(all)), { done: 5, total: 5, percent: 100, complete: true });
  assert.equal(startProgress(gettingStartedItems({ ...none, aiConfigured: true, profileReady: true })).percent, 40);
});
