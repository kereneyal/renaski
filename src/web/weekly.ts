/*
 * The weekly progress summary (ADR 1043): in one place, what the job search
 * did in the last seven local days and the handful of matches worth acting on
 * next. A read-only recap — every number is a count of stored rows, nothing is
 * asked of a model, nothing is sent, and nothing is written.
 *
 * Pure. The week is the seven calendar days ending today, in the dashboard's
 * zone (ADR 0061 / display-zone.ts); `dayIn` turns an event's timestamp into
 * its local day so a late-night action falls on the right day whatever the
 * server's clock reads. The route counts the current-state metrics (matches,
 * almost-ready) with reproducible /jobs queries and hands this module the
 * activity timestamps to bucket. Tested in weekly.test.ts.
 */

import { dayIn } from './applications-export';
import { addDays } from './today';
import type { ShortlistEntry } from './jobs-shortlist';

/** The window: today and the six days before it. */
export const WEEK_DAYS = 7;

/** The actions the card lists at most, so it stays a glance, never a backlog. */
export const WEEKLY_ACTIONS = 3;

/** The five numbers the recap shows, in the order they are read. */
export type WeeklyKey = 'matches' | 'comparisons' | 'tailored' | 'tasksDone' | 'almostReady';

export interface WeeklyStat {
  key: WeeklyKey;
  count: number;
  /** A filtered list that shows exactly these rows, when a screen exists; else null (ADR 1025 rule). */
  href: string | null;
}

export interface WeeklySummary {
  /** The oldest day in the window, YYYY-MM-DD local. */
  rangeStart: string;
  /** Today, YYYY-MM-DD local. */
  today: string;
  stats: WeeklyStat[];
  /** Up to WEEKLY_ACTIONS matches to pick up next — the /jobs shortlist's own entries. */
  actions: ShortlistEntry[];
  /** True when the week is quiet AND there is nothing to act on: the page shows a useful empty state. */
  empty: boolean;
}

/** The oldest day in the window for a given today (YYYY-MM-DD). */
export function weekStartDay(today: string): string {
  return addDays(today, -(WEEK_DAYS - 1));
}

/**
 * Whether a local day string falls inside the window [weekStart .. today].
 * Pure string comparison — YYYY-MM-DD sorts chronologically.
 */
export function inWeek(day: string, today: string): boolean {
  return day >= weekStartDay(today) && day <= today;
}

/**
 * How many of `dates` fall in the week, each placed on its day in `zone`. A
 * timestamp is assigned to the calendar day it reads as locally, so the count
 * does not drift when the server runs in UTC and the person is hours away.
 */
export function countInWeek(dates: readonly Date[], today: string, zone: string): number {
  let n = 0;
  for (const at of dates) if (inWeek(dayIn(at, zone), today)) n++;
  return n;
}

/** Everything the route gathered for the recap; the pure builder only arranges it. */
export interface WeeklyInput {
  today: string;
  zone: string;
  /** New matches that cleared the threshold this week, with the /jobs link that reproduces the count. */
  matches: { count: number; href: string | null };
  /** Timestamps of the non-draft comparisons run (ResumeMatch.createdAt). */
  comparisonAt: readonly Date[];
  /** Timestamps of the tailored resumes prepared (pack queued / resume document kept). */
  tailoredAt: readonly Date[];
  /** Timestamps of the prep tasks marked done (Task.doneAt). */
  tasksDoneAt: readonly Date[];
  /** Open matches one step from ready now (compared, cleared the floor, no tailored file yet). */
  almostReady: { count: number; href: string | null };
  /** The matches worth acting on next — already ranked and capped by the shortlist. */
  actions: readonly ShortlistEntry[];
}

/**
 * Arrange the gathered signals into the recap. The activity counts are bucketed
 * to the week here; the current-state counts and their links come from the
 * route's reproducible queries. `empty` is true only when every number is zero
 * and there is nothing to pick up — then the page invites the first step.
 */
export function buildWeeklySummary(input: WeeklyInput): WeeklySummary {
  const comparisons = countInWeek(input.comparisonAt, input.today, input.zone);
  const tailored = countInWeek(input.tailoredAt, input.today, input.zone);
  const tasksDone = countInWeek(input.tasksDoneAt, input.today, input.zone);
  const stats: WeeklyStat[] = [
    { key: 'matches', count: input.matches.count, href: input.matches.href },
    { key: 'comparisons', count: comparisons, href: null },
    { key: 'tailored', count: tailored, href: null },
    { key: 'tasksDone', count: tasksDone, href: null },
    { key: 'almostReady', count: input.almostReady.count, href: input.almostReady.href },
  ];
  const actions = input.actions.slice(0, WEEKLY_ACTIONS);
  const empty = stats.every((s) => s.count === 0) && actions.length === 0;
  return { rangeStart: weekStartDay(input.today), today: input.today, stats, actions, empty };
}
