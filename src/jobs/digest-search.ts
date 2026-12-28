/**
 * What the searches did between two digests, read off their `cron_run` rows
 * (pure). A digest with no matches used to say only "No new matches", which
 * read the same when the search ran and found nothing, when it was paused for
 * five days (2026-12-20 to 25), and when every source failed. This tells the
 * three apart, so an empty digest is never mistaken for an empty market.
 */

import type { MessageKey } from '../i18n/catalog';
import type { MessageParams } from '../i18n/message';

/** One `fetch` / `fetch-now` run, as `cron_run` stores it. */
export interface SearchRunRow {
  status: string;
  stats: unknown;
}

export type DigestSearch =
  /** At least one search read a source: what all of them read and stored, and how the last one fared. */
  | { kind: 'ran'; runs: number; read: number; stored: number; failedSources: number; sources: number }
  /** Searches ran and none read anything: each failed, or every source failed in it. */
  | { kind: 'failed'; runs: number }
  /** No search read anything, and none failed: paused, outside the hours, or nothing to run. */
  | { kind: 'none'; reason: 'paused' | 'schedule' | 'other' };

function num(stats: Record<string, unknown>, key: string): number {
  const v = stats[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Oldest first or newest first does not matter but for `failedSources`: pass them oldest first. */
export function summarizeSearches(rows: readonly SearchRunRow[]): DigestSearch {
  let runs = 0;
  let failed = 0;
  let read = 0;
  let stored = 0;
  let last: { failedSources: number; sources: number } | null = null;
  const reasons = new Set<string>();
  for (const row of rows) {
    const stats = row.stats !== null && typeof row.stats === 'object' ? (row.stats as Record<string, unknown>) : {};
    if (row.status === 'FAILED') {
      failed += 1;
      continue;
    }
    if (row.status !== 'OK') continue;
    if (typeof stats.reason === 'string') {
      reasons.add(stats.reason);
      continue;
    }
    if (typeof stats.fetched !== 'number') continue;
    const sources = num(stats, 'sources');
    const sourcesFailed = num(stats, 'sourcesFailed');
    if (sources > 0 && sourcesFailed >= sources) {
      failed += 1;
      continue;
    }
    runs += 1;
    read += num(stats, 'fetched');
    stored += num(stats, 'persisted');
    last = { failedSources: sourcesFailed, sources };
  }
  if (last !== null) return { kind: 'ran', runs, read, stored, ...last };
  if (failed > 0) return { kind: 'failed', runs: failed };
  if (reasons.has('fetching-paused')) return { kind: 'none', reason: 'paused' };
  if (reasons.has('outside-schedule')) return { kind: 'none', reason: 'schedule' };
  return { kind: 'none', reason: 'other' };
}

/** The catalog message and its parameters for one summary: each channel words it in its own markup. */
function digestSearchMessage(search: DigestSearch): [MessageKey, MessageParams] {
  switch (search.kind) {
    case 'ran':
      return [
        'digest.search.ran',
        { runs: search.runs, read: search.read, stored: search.stored, failed: search.failedSources, sources: search.sources },
      ];
    case 'failed':
      return ['digest.search.failed', { runs: search.runs }];
    case 'none':
      return ['digest.search.none', { reason: search.reason }];
  }
}

/**
 * What a recap reports besides its list: what the searches did, and how many
 * matches already went out as alerts of their own since the last recap — the
 * recap lists only what was never sent, so no match arrives twice.
 */
export interface DigestActivity {
  search: DigestSearch;
  /** Matches alerted since the last recap (`Job.alertedAt`), sent on their own and not listed again. */
  sent: number;
}

/** The lines a recap adds, as catalog messages: first the one that replaces "No new matches" when matches were sent, then the rest. */
export function digestActivityLines(activity: DigestActivity, listed: number): { lead: [MessageKey, MessageParams] | null; lines: [MessageKey, MessageParams][] } {
  const lines: [MessageKey, MessageParams][] = [digestSearchMessage(activity.search)];
  if (activity.sent === 0) return { lead: null, lines };
  if (listed === 0) return { lead: ['digest.emptySent', { n: activity.sent }], lines };
  return { lead: null, lines: [...lines, ['digest.alsoSent', { n: activity.sent }]] };
}
