import type { BoardColumnKey } from './jobs-board';

/*
 * "No response?" on the jobs board (feature 3), pure. An application still at
 * Applied whose last sign of progress is NO_RESPONSE_DAYS old or more is
 * offered a move to No response. It is a suggestion: the person moves it,
 * puts it off ("Not now", asked again a period later) or turns it off for the
 * job. Progress is what this machine recorded: the apply day, a stage
 * change, an interview round. An application with no apply day is never
 * offered (the count starts there, and is not guessed).
 */

export const NO_RESPONSE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ProgressInput {
  appliedAt: Date | null;
  /** Stage changes into a stage (the day each happened). */
  stageDays: readonly Date[];
  /** Interview rounds: when each was added, and when it is set for. */
  roundDays: readonly Date[];
}

/** The last recorded sign of progress, or null without an apply day. */
export function lastProgress(input: ProgressInput, now: Date): Date | null {
  if (!input.appliedAt) return null;
  const days = [input.appliedAt, ...input.stageDays, ...input.roundDays].filter((d) => d.getTime() <= now.getTime());
  return new Date(Math.max(...days.map((d) => d.getTime())));
}

export interface SuggestInput {
  column: BoardColumnKey;
  lastProgress: Date | null;
  snoozedUntil: Date | null;
  muted: boolean;
}

export function suggestsNoResponse(input: SuggestInput, now: Date): boolean {
  if (input.column !== 'APPLIED' || input.muted || input.lastProgress === null) return false;
  if (input.snoozedUntil && input.snoozedUntil.getTime() > now.getTime()) return false;
  return now.getTime() - input.lastProgress.getTime() >= NO_RESPONSE_DAYS * DAY_MS;
}

/** "Not now" asks again a whole period later. */
export function snoozeUntil(now: Date): Date {
  return new Date(now.getTime() + NO_RESPONSE_DAYS * DAY_MS);
}

/** Whole days since `since`, for "12 days in Applied". */
export function daysSince(since: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));
}
