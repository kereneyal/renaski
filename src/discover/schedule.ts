/*
 * Pure scheduling, timezone/DST, quiet-hours, missed-run policy, and digest
 * summarization logic for opt-in Job Discovery scheduling (Phase B).
 *
 * Pure: zero DB, zero HTTP, zero LLM calls.
 */

import { z } from 'zod';

export const SCHEDULE_FREQUENCIES = ['daily', 'weekdays', 'weekly'] as const;
export type ScheduleFrequency = (typeof SCHEDULE_FREQUENCIES)[number];

export const MISSED_POLICIES = ['skip_to_next', 'run_once_if_missed'] as const;
export type MissedPolicy = (typeof MISSED_POLICIES)[number];

function isValidTimezone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export const DiscoverScheduleInputSchema = z.object({
  enabled: z.boolean().default(false),
  paused: z.boolean().default(false),
  frequency: z.enum(SCHEDULE_FREQUENCIES).default('daily'),
  weekdays: z
    .array(z.number().int().min(1).max(7))
    .min(1)
    .max(7)
    .transform((d) => [...new Set(d)].sort((a, b) => a - b))
    .default([1, 2, 3, 4, 5]),
  runHour: z.number().int().min(0).max(23).default(9),
  runMinute: z.number().int().min(0).max(59).default(0),
  timezone: z.string().trim().refine(isValidTimezone, 'Invalid IANA timezone').default('UTC'),
  quietStartHour: z.number().int().min(0).max(23).nullable().default(null),
  quietEndHour: z.number().int().min(0).max(23).nullable().default(null),
  missedPolicy: z.enum(MISSED_POLICIES).default('skip_to_next'),
});

export type DiscoverScheduleConfig = z.infer<typeof DiscoverScheduleInputSchema>;

export interface LocalWallClock {
  year: number;
  month: number;
  day: number;
  weekday: number; // 1 = Mon .. 7 = Sun
  hour: number;
  minute: number;
  dateKey: string; // YYYY-MM-DD
}

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export function localWallClock(now: Date, timezone: string): LocalWallClock {
  const tz = isValidTimezone(timezone) ? timezone : 'UTC';
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const weekday = WEEKDAY_MAP[get('weekday')] ?? 1;
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, weekday, hour, minute, dateKey };
}

export function isInQuietHours(
  hour: number,
  quietStartHour: number | null,
  quietEndHour: number | null,
): boolean {
  if (quietStartHour === null || quietEndHour === null) return false;
  if (quietStartHour === quietEndHour) return false;
  if (quietStartHour < quietEndHour) {
    return hour >= quietStartHour && hour < quietEndHour;
  }
  // Wrap-around overnight e.g. 22 -> 07
  return hour >= quietStartHour || hour < quietEndHour;
}

function allowedWeekdaysForSchedule(
  frequency: ScheduleFrequency,
  weekdays: readonly number[],
): number[] {
  if (frequency === 'daily') return [1, 2, 3, 4, 5, 6, 7];
  if (frequency === 'weekdays') return [1, 2, 3, 4, 5];
  return weekdays.length > 0 ? [...weekdays] : [1];
}

function scheduleSlotKey(clock: LocalWallClock, timezone: string): string {
  return `${clock.dateKey}@${timezone}`;
}

export interface ScheduleDueEvaluation {
  due: boolean;
  reason:
    | 'due'
    | 'disabled'
    | 'paused'
    | 'quiet_hours'
    | 'wrong_day'
    | 'before_time'
    | 'already_ran_slot'
    | 'missed_window_skipped';
  slotKey: string;
}

const SKIP_WINDOW_MINUTES = 60;

export function evaluateScheduleDue(
  schedule: DiscoverScheduleConfig & { lastScheduledSlot?: string | null },
  now: Date,
): ScheduleDueEvaluation {
  const clock = localWallClock(now, schedule.timezone);
  const slotKey = scheduleSlotKey(clock, schedule.timezone);

  if (!schedule.enabled) return { due: false, reason: 'disabled', slotKey };
  if (schedule.paused) return { due: false, reason: 'paused', slotKey };
  if (isInQuietHours(clock.hour, schedule.quietStartHour, schedule.quietEndHour)) {
    return { due: false, reason: 'quiet_hours', slotKey };
  }
  if (schedule.lastScheduledSlot === slotKey) {
    return { due: false, reason: 'already_ran_slot', slotKey };
  }

  const allowed = allowedWeekdaysForSchedule(schedule.frequency, schedule.weekdays);
  if (!allowed.includes(clock.weekday)) {
    return { due: false, reason: 'wrong_day', slotKey };
  }

  const nowMins = clock.hour * 60 + clock.minute;
  const targetMins = schedule.runHour * 60 + schedule.runMinute;
  if (nowMins < targetMins) {
    return { due: false, reason: 'before_time', slotKey };
  }

  if (schedule.missedPolicy === 'skip_to_next' && nowMins - targetMins > SKIP_WINDOW_MINUTES) {
    return { due: false, reason: 'missed_window_skipped', slotKey };
  }

  return { due: true, reason: 'due', slotKey };
}

/**
 * Compute the next upcoming run timestamp (at most 14 days ahead) for UI preview.
 */
export function computeNextRunAt(
  schedule: DiscoverScheduleConfig & { lastScheduledSlot?: string | null },
  now: Date,
): Date | null {
  if (!schedule.enabled || schedule.paused) return null;
  const allowed = allowedWeekdaysForSchedule(schedule.frequency, schedule.weekdays);
  const stepMs = 15 * 60_000;
  const startMs = Math.ceil(now.getTime() / stepMs) * stepMs;
  const maxSteps = (14 * 24 * 60) / 15;

  for (let i = 0; i <= maxSteps; i++) {
    const candidate = new Date(startMs + i * stepMs);
    const clock = localWallClock(candidate, schedule.timezone);
    const slotKey = scheduleSlotKey(clock, schedule.timezone);
    if (schedule.lastScheduledSlot === slotKey) continue;
    if (!allowed.includes(clock.weekday)) continue;
    if (isInQuietHours(clock.hour, schedule.quietStartHour, schedule.quietEndHour)) continue;
    const candMins = clock.hour * 60 + clock.minute;
    const targetMins = schedule.runHour * 60 + schedule.runMinute;
    if (candMins >= targetMins && candMins - targetMins < 15) {
      return candidate;
    }
  }
  return null;
}

/**
 * If created during quiet hours, defer `Notice.deliverAfter` to the end of quiet hours.
 */
export function computeNoticeDeliverAfter(
  now: Date,
  timezone: string,
  quietStartHour: number | null,
  quietEndHour: number | null,
): Date {
  const startClock = localWallClock(now, timezone);
  if (!isInQuietHours(startClock.hour, quietStartHour, quietEndHour)) {
    return now;
  }
  const stepMs = 15 * 60_000;
  const baseMs = Math.ceil(now.getTime() / stepMs) * stepMs;
  for (let i = 1; i <= 96; i++) {
    const candidate = new Date(baseMs + i * stepMs);
    const clock = localWallClock(candidate, timezone);
    if (!isInQuietHours(clock.hour, quietStartHour, quietEndHour)) {
      return candidate;
    }
  }
  return now;
}

export interface DiscoverDigestItemSummary {
  resultId: number;
  listingId: number;
  title: string;
  employerName: string;
  fitScore: number | null;
  fitBand: string | null;
  hasDeepEval: boolean;
}

export interface DiscoverDigestFailedSource {
  companyName: string;
  provider: string;
  errorKind: string | null;
}

export interface DiscoverDigestSummary {
  newJobs: DiscoverDigestItemSummary[];
  failedSources: DiscoverDigestFailedSource[];
}
