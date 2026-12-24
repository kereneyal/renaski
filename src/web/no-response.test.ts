import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NO_RESPONSE_DAYS, daysSince, lastProgress, snoozeUntil, suggestsNoResponse } from './no-response';

const now = new Date('2026-12-23T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe('No response? suggestion', () => {
  it('counts from the apply day, and the latest progress resets it', () => {
    assert.equal(lastProgress({ appliedAt: null, stageDays: [daysAgo(1)], roundDays: [] }, now), null);
    assert.deepEqual(lastProgress({ appliedAt: daysAgo(40), stageDays: [daysAgo(35)], roundDays: [daysAgo(10)] }, now), daysAgo(10));
    // A round set for next week is not progress yet.
    assert.deepEqual(lastProgress({ appliedAt: daysAgo(40), stageDays: [], roundDays: [new Date(now.getTime() + 86_400_000)] }, now), daysAgo(40));
  });

  it('offers the move only at Applied, after the whole period, unless put off or turned off', () => {
    const quiet = { column: 'APPLIED' as const, lastProgress: daysAgo(NO_RESPONSE_DAYS), snoozedUntil: null, muted: false };
    assert.equal(suggestsNoResponse(quiet, now), true);
    assert.equal(suggestsNoResponse({ ...quiet, lastProgress: daysAgo(NO_RESPONSE_DAYS - 1) }, now), false);
    assert.equal(suggestsNoResponse({ ...quiet, column: 'FINAL' }, now), false);
    assert.equal(suggestsNoResponse({ ...quiet, muted: true }, now), false);
    assert.equal(suggestsNoResponse({ ...quiet, snoozedUntil: snoozeUntil(now) }, now), false);
    assert.equal(suggestsNoResponse({ ...quiet, snoozedUntil: daysAgo(1) }, now), true);
    assert.equal(suggestsNoResponse({ ...quiet, lastProgress: null }, now), false);
  });

  it('counts whole days', () => {
    assert.equal(daysSince(daysAgo(12), now), 12);
    assert.equal(daysSince(new Date(now.getTime() + 1000), now), 0);
  });
});
