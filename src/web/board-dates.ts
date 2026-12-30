import type { JobStatus } from '../generated/prisma/client';
import { appliedColumnOf, isAppliedColumn, type BoardColumnKey } from './jobs-board';
import { isPrepStage } from './stage-config';
import { dayIn } from './applications-export';

/*
 * When a card entered the column it stands in (jobs board, feature 4), pure.
 * Only a recorded fact dates it, never a guess:
 *   - a status column: the last status change into it (job_status_event); a
 *     job stored since the history began and never changed since, its
 *     storing; an Alerted job, the moment its alert went out;
 *   - an applied column: the last stage change that brought the job into it
 *     from another column (job_stage_event, backfilled rows excluded, as on
 *     /applications); Applied with no such row, the apply day.
 * Anything else is null. `cardDate` then falls back to the day the job was
 * stored (`Job.fetchedAt`, written once at insert), worded as "Added to
 * Renaski on …" and never as the day it entered the column; with no
 * believable storing day either, the card says "Date unavailable".
 */

export interface StatusChange {
  toStatus: JobStatus;
  changedAt: Date;
}

export interface StageChange {
  fromStage: string | null;
  toStage: string | null;
  occurredOn: Date;
  recordedAt: Date;
  source: string;
}

export interface EntryInput {
  column: BoardColumnKey;
  fetchedAt: Date;
  alertedAt: Date | null;
  appliedAt: Date | null;
  statusEvents: readonly StatusChange[];
  stageEvents: readonly StageChange[];
  /** Since when every status change is on record (AppSettings.statusHistorySince). */
  historySince: Date;
  work: readonly string[];
}

function latest<T>(rows: readonly T[], at: (row: T) => Date): T | undefined {
  return [...rows].sort((a, b) => at(b).getTime() - at(a).getTime())[0];
}

/** The applied column a stage is in, or null for none or a step before applying. */
function inApplied(stage: string | null, work: readonly string[]) {
  return stage === null || isPrepStage(stage) ? null : appliedColumnOf(stage, work);
}

export function columnEntry(input: EntryInput): Date | null {
  const { column, work } = input;
  if (isAppliedColumn(column)) {
    const entered = latest(
      input.stageEvents.filter((e) => e.source !== 'backfill' && inApplied(e.toStage, work) === column && inApplied(e.fromStage, work) !== column),
      (e) => e.recordedAt,
    );
    if (entered) return entered.occurredOn;
    return column === 'APPLIED' ? input.appliedAt : null;
  }
  const changed = latest(input.statusEvents.filter((e) => e.toStatus === column), (e) => e.changedAt);
  if (changed) return changed.changedAt;
  // A status no recorded change led to is the one the job was stored with, if it was stored since the record began.
  if (input.statusEvents.length === 0 && input.fetchedAt >= input.historySince) return input.fetchedAt;
  if (column === 'ALERTED') return input.alertedAt;
  return null;
}

/** What a card's date line says: when it entered its column, or only when it was stored. */
export type CardDate = { kind: 'entered'; at: Date } | { kind: 'added'; at: Date } | null;

/**
 * The card's date: the column entry when a fact gives it, else the storing
 * day, which is a fact about the job and not about its status. A storing day
 * (or an entry) after `now` is not believed (a clock that was wrong), so the card says no
 * date rather than a wrong one.
 */
export function cardDate(input: EntryInput, now: Date): CardDate {
  const believable = (at: Date) => at.getTime() <= now.getTime();
  const entered = columnEntry(input);
  if (entered) return believable(entered) ? { kind: 'entered', at: entered } : null;
  return believable(input.fetchedAt) ? { kind: 'added', at: input.fetchedAt } : null;
}

const DAY_MS = 86_400_000;

/**
 * Whole calendar days from `since` to `now` in the dashboard's zone, so a card
 * dated yesterday never reads "today" because fewer than 24 hours passed.
 */
export function calendarDaysSince(since: Date, now: Date, timeZone: string): number {
  const a = Date.parse(`${dayIn(since, timeZone)}T00:00:00Z`);
  const b = Date.parse(`${dayIn(now, timeZone)}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / DAY_MS));
}
