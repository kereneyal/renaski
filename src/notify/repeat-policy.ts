/*
 * When a message that repeats a standing state says it again (pure).
 *
 * Two summaries describe a state rather than an event: the sources that keep
 * failing (in the digest) and the applications with no answer (the stale
 * reminder). Both used to repeat their full list at every run: the live
 * channel showed the same three failing sources at 18:00, 08:00 and 18:00
 * (2026-12-28/29) and the same applications two mornings in a row. The rule
 * here is one sentence each:
 *
 * - Failing sources: named in full when the set, or one source's status,
 *   differs from the last digest; otherwise one short line that they are
 *   still failing. A new failure is never folded.
 * - Applications with no answer: the full list once a week; between, a
 *   message only when an application joined the list, naming the new ones
 *   and counting the rest.
 *
 * What was last said is kept in the run's own stats (`cron_run`), so it
 * survives a restart and a failed run leaves it where it was.
 */

/** The digest's quiet sources as one comparable key: who, and in what state — never the streak, which grows every hour. */
export function quietSourcesKey(sources: readonly { name: string; atsType: string; status: string | null }[]): string {
  return sources
    .map((s) => `${s.atsType}|${s.name}|${s.status ?? ''}`)
    .sort()
    .join('\n');
}

/** Whether the digest names the failing sources in full, or says in one line that they are the same as last time. */
export function quietSourcesReport(currentKey: string, previousKey: string | null): 'full' | 'unchanged' {
  return currentKey !== '' && previousKey !== null && currentKey === previousKey ? 'unchanged' : 'full';
}

/** How often the no-answer reminder lists everything, even with nothing new. */
export const STALE_FULL_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** What the last reminder said: the applications it covered and when it last listed them all. */
export interface StaleState {
  reported: number[];
  fullAt: Date | null;
}

export type StalePlan =
  /** Everything, as before: the first reminder, or a week since the last full list. */
  | { send: 'full' }
  /** Only the applications that joined since the last reminder, the rest counted. */
  | { send: 'new'; newIds: number[] }
  /** Nothing joined and the week is not over: no message. */
  | { send: 'none' };

export function planStaleReminder(currentIds: readonly number[], previous: StaleState | null, now: Date): StalePlan {
  if (previous === null || previous.fullAt === null) return { send: 'full' };
  if (now.getTime() - previous.fullAt.getTime() >= STALE_FULL_EVERY_MS) return { send: 'full' };
  const known = new Set(previous.reported);
  const newIds = currentIds.filter((id) => !known.has(id));
  return newIds.length > 0 ? { send: 'new', newIds } : { send: 'none' };
}

/** The state a run leaves for the next one, after it sent `plan` (or could not send it). */
export function staleStateAfter(currentIds: readonly number[], previous: StaleState | null, plan: StalePlan, sent: boolean, now: Date): StaleState {
  if (!sent) return previous ?? { reported: [], fullAt: null };
  if (plan.send === 'full') return { reported: [...currentIds], fullAt: now };
  // An application that got its answer leaves the list; one that joined is now reported.
  return { reported: [...currentIds], fullAt: previous?.fullAt ?? now };
}

/** The state as a run's stats store it: strings, so /runs leaves them in its raw block. */
export function staleStateStats(state: StaleState): { reported: string; fullAt: string } {
  return { reported: state.reported.join(','), fullAt: state.fullAt?.toISOString() ?? '' };
}

export function readStaleState(stats: unknown): StaleState | null {
  if (stats === null || typeof stats !== 'object') return null;
  const { reported, fullAt } = stats as Record<string, unknown>;
  if (typeof reported !== 'string' || typeof fullAt !== 'string') return null;
  const ids = reported === '' ? [] : reported.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const at = fullAt === '' ? null : new Date(fullAt);
  return { reported: ids, fullAt: at !== null && Number.isNaN(at.getTime()) ? null : at };
}

/**
 * A scheduled summary that already went out on this hour's beat: a restart
 * inside the hour, or a second worker on the same database, must not send it
 * again. The cron beats once an hour, so two legitimate runs are an hour apart.
 */
export const SAME_BEAT_MS = 50 * 60 * 1000;
