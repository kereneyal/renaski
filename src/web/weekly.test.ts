import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWeeklySummary,
  countInWeek,
  inWeek,
  weekStartDay,
  WEEK_DAYS,
  WEEKLY_ACTIONS,
  type WeeklyInput,
} from './weekly';
import type { ShortlistEntry } from './jobs-shortlist';

const TODAY = '2026-10-27';

function entry(id: number): ShortlistEntry {
  return {
    id,
    title: `Job ${id}`,
    company: `Co ${id}`,
    fitScore: 90,
    reasons: [],
    blockers: [],
    missing: [],
    action: { label: 'Compare', href: `/jobs/${id}?tab=match` },
  };
}

const base: WeeklyInput = {
  today: TODAY,
  zone: 'UTC',
  matches: { count: 0, href: null },
  comparisonAt: [],
  tailoredAt: [],
  tasksDoneAt: [],
  almostReady: { count: 0, href: null },
  actions: [],
};

describe('weekly — the window', () => {
  it('starts six days before today, so the week is seven days', () => {
    assert.equal(weekStartDay(TODAY), '2026-10-21');
    assert.equal(WEEK_DAYS, 7);
  });

  it('includes both ends and excludes the day before the start and tomorrow', () => {
    assert.equal(inWeek('2026-10-27', TODAY), true, 'today');
    assert.equal(inWeek('2026-10-21', TODAY), true, 'first day');
    assert.equal(inWeek('2026-10-20', TODAY), false, 'day before the window');
    assert.equal(inWeek('2026-10-28', TODAY), false, 'tomorrow');
  });

  it('crosses a month boundary correctly', () => {
    assert.equal(weekStartDay('2026-11-02'), '2026-10-27');
    assert.equal(inWeek('2026-10-27', '2026-11-02'), true);
    assert.equal(inWeek('2026-10-26', '2026-11-02'), false);
  });
});

describe('weekly — countInWeek buckets by local day (timezone edges)', () => {
  it('counts a timestamp inside the window and ignores one outside it', () => {
    const dates = [new Date('2026-10-25T12:00:00Z'), new Date('2026-10-19T12:00:00Z')];
    assert.equal(countInWeek(dates, TODAY, 'UTC'), 1);
  });

  it('places a late-evening instant on the local day, not the UTC day', () => {
    // 2026-10-21T04:30:00Z is 2026-10-20 21:30 in Los Angeles — the day BEFORE the window.
    const at = new Date('2026-10-21T04:30:00Z');
    assert.equal(countInWeek([at], TODAY, 'UTC'), 1, 'UTC: inside the window');
    assert.equal(countInWeek([at], TODAY, 'America/Los_Angeles'), 0, 'LA: a day too early');
  });

  it('places an early-morning instant forward across the dateline', () => {
    // 2026-10-27T20:00:00Z is 2026-10-28 06:00 in Sydney — tomorrow, outside the window.
    const at = new Date('2026-10-27T20:00:00Z');
    assert.equal(countInWeek([at], TODAY, 'UTC'), 1, 'UTC: still today');
    assert.equal(countInWeek([at], TODAY, 'Australia/Sydney'), 0, 'Sydney: tomorrow');
  });

  it('counts the boundary day itself in zone', () => {
    const at = new Date('2026-10-21T23:30:00Z');
    assert.equal(countInWeek([at], TODAY, 'UTC'), 1);
  });
});

describe('weekly — buildWeeklySummary', () => {
  it('lays the five stats out in a fixed order', () => {
    const s = buildWeeklySummary(base);
    assert.deepEqual(
      s.stats.map((x) => x.key),
      ['matches', 'comparisons', 'tailored', 'tasksDone', 'almostReady'],
    );
    assert.equal(s.rangeStart, '2026-10-21');
    assert.equal(s.today, TODAY);
  });

  it('counts activity within the week and passes current-state counts through', () => {
    const inside = new Date('2026-10-24T09:00:00Z');
    const outside = new Date('2026-10-01T09:00:00Z');
    const s = buildWeeklySummary({
      ...base,
      matches: { count: 5, href: '/jobs?posted=7d&minFit=70' },
      comparisonAt: [inside, inside, outside],
      tailoredAt: [inside],
      tasksDoneAt: [outside],
      almostReady: { count: 2, href: null },
    });
    const by = Object.fromEntries(s.stats.map((x) => [x.key, x.count]));
    assert.equal(by.matches, 5);
    assert.equal(by.comparisons, 2, 'the two inside the week, not the old one');
    assert.equal(by.tailored, 1);
    assert.equal(by.tasksDone, 0, 'the only one is outside the week');
    assert.equal(by.almostReady, 2);
  });

  it('keeps the matches and almost-ready links, and never invents one for the activity counts', () => {
    const s = buildWeeklySummary({
      ...base,
      matches: { count: 3, href: '/jobs?posted=7d&minFit=70' },
      almostReady: { count: 1, href: '/jobs?x=1' },
    });
    const href = Object.fromEntries(s.stats.map((x) => [x.key, x.href]));
    assert.equal(href.matches, '/jobs?posted=7d&minFit=70');
    assert.equal(href.almostReady, '/jobs?x=1');
    assert.equal(href.comparisons, null);
    assert.equal(href.tailored, null);
    assert.equal(href.tasksDone, null);
  });

  it('caps the actions at WEEKLY_ACTIONS', () => {
    const s = buildWeeklySummary({ ...base, actions: [entry(1), entry(2), entry(3), entry(4)] });
    assert.equal(s.actions.length, WEEKLY_ACTIONS);
    assert.deepEqual(
      s.actions.map((a) => a.id),
      [1, 2, 3],
    );
  });

  it('is empty only when nothing happened and nothing is left to act on', () => {
    assert.equal(buildWeeklySummary(base).empty, true);
    assert.equal(buildWeeklySummary({ ...base, actions: [entry(1)] }).empty, false, 'an action to pick up');
    assert.equal(buildWeeklySummary({ ...base, matches: { count: 1, href: null } }).empty, false, 'a match this week');
    assert.equal(
      buildWeeklySummary({ ...base, tasksDoneAt: [new Date('2026-10-24T09:00:00Z')] }).empty,
      false,
      'a task done this week',
    );
  });
});
