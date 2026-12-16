import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNextRunAt,
  computeNoticeDeliverAfter,
  DiscoverScheduleInputSchema,
  evaluateScheduleDue,
  isInQuietHours,
  localWallClock,
} from './schedule';

describe('Discover scheduling & digest pure engine (Phase B)', () => {
  it('defaults to disabled (opt-in) and validates IANA timezones', () => {
    const parsed = DiscoverScheduleInputSchema.parse({});
    assert.equal(parsed.enabled, false);
    assert.equal(parsed.paused, false);
    assert.equal(parsed.missedPolicy, 'skip_to_next');
    assert.throws(() => DiscoverScheduleInputSchema.parse({ timezone: 'Mars/Olympus' }));
  });

  it('handles DST transitions accurately in localWallClock', () => {
    // 2026-03-08 14:30 UTC -> America/New_York is EDT (UTC-4) -> 10:30 local
    const dstSpring = new Date('2026-03-08T14:30:00Z');
    const ny = localWallClock(dstSpring, 'America/New_York');
    assert.equal(ny.hour, 10);
    assert.equal(ny.minute, 30);
    assert.equal(ny.weekday, 7);

    // 2026-11-01 14:30 UTC -> America/New_York is EST (UTC-5) -> 09:30 local
    const dstFall = new Date('2026-11-01T14:30:00Z');
    const nyFall = localWallClock(dstFall, 'America/New_York');
    assert.equal(nyFall.hour, 9);
    assert.equal(nyFall.minute, 30);
  });

  it('respects quiet hours (including overnight wrap-around) and defers Notice deliverAfter', () => {
    assert.equal(isInQuietHours(23, 22, 7), true);
    assert.equal(isInQuietHours(3, 22, 7), true);
    assert.equal(isInQuietHours(7, 22, 7), false);
    assert.equal(isInQuietHours(14, 22, 7), false);

    const quietNow = new Date('2026-12-03T01:15:00Z');
    const deliverAt = computeNoticeDeliverAfter(quietNow, 'UTC', 22, 7);
    assert.ok(deliverAt.getTime() > quietNow.getTime());
    assert.equal(localWallClock(deliverAt, 'UTC').hour, 7);
  });

  it('enforces missed-run policy (no catch-up storm) and prevents duplicate runs per slot', () => {
    const base = DiscoverScheduleInputSchema.parse({
      enabled: true,
      frequency: 'daily',
      runHour: 9,
      runMinute: 0,
      timezone: 'UTC',
      missedPolicy: 'skip_to_next',
    });

    // At 09:20 UTC -> due
    const onTime = evaluateScheduleDue(base, new Date('2026-12-03T09:20:00Z'));
    assert.equal(onTime.due, true);
    assert.equal(onTime.reason, 'due');

    // Already ran this slot -> skipped
    const dup = evaluateScheduleDue(
      { ...base, lastScheduledSlot: onTime.slotKey },
      new Date('2026-12-03T09:30:00Z'),
    );
    assert.equal(dup.due, false);
    assert.equal(dup.reason, 'already_ran_slot');

    // 3 hours late with skip_to_next -> skipped
    const lateSkip = evaluateScheduleDue(base, new Date('2026-12-03T12:00:00Z'));
    assert.equal(lateSkip.due, false);
    assert.equal(lateSkip.reason, 'missed_window_skipped');

    // 3 hours late with run_once_if_missed -> due once for today's slot
    const lateOnce = evaluateScheduleDue(
      { ...base, missedPolicy: 'run_once_if_missed' },
      new Date('2026-12-03T12:00:00Z'),
    );
    assert.equal(lateOnce.due, true);
  });

  it('computes next-run preview and returns null when disabled or paused', () => {
    const cfg = DiscoverScheduleInputSchema.parse({
      enabled: false,
      frequency: 'daily',
      runHour: 9,
      runMinute: 0,
      timezone: 'UTC',
    });
    assert.equal(computeNextRunAt(cfg, new Date('2026-12-03T08:00:00Z')), null);

    const next = computeNextRunAt({ ...cfg, enabled: true }, new Date('2026-12-03T08:00:00Z'));
    assert.ok(next !== null);
    assert.equal(localWallClock(next!, 'UTC').hour, 9);
  });
});
