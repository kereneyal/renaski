/*
 * The daily review: what the last finished Discover scan found that still
 * waits for a decision, best fit first. Pure — no DB, no HTTP, no AI. Every
 * count is read off the stored run and results; the fit is the deterministic
 * score `fit.ts` already wrote.
 *
 * The window runs from the end of the scan before the latest finished one
 * (none: from the start) to the end of the latest finished one. A scan that
 * ended OK or PARTIAL counts as finished; a FAILED or RUNNING one never moves
 * the window. Only NEW results are reviewed: SEEN ("later"), SAVED and
 * DISMISSED are decisions already made. A possible duplicate, a stale or
 * closed listing, and a listing whose job was already applied to are left out.
 */

import type { DiscoverFitBand } from './fit';

/** The cards shown at first; the rest are counted. */
export const REVIEW_LIMIT = 10;

/** Run states that mean the scan finished and its results can be read. */
export const FINISHED_RUN_STATES = ['OK', 'PARTIAL'] as const;

/** Bands that clear the review's bar ("strong match" / "possible"). */
const STRONG_BANDS: ReadonlySet<string> = new Set<DiscoverFitBand>(['strong']);
const POSSIBLE_BANDS: ReadonlySet<string> = new Set<DiscoverFitBand>(['good', 'partial']);

const APPLIED_STATUS = 'APPLIED';

export interface ReviewRun {
  id: number;
  status: string;
  finishedAt: Date | null;
  jobsFetched: number;
}

export interface ReviewCandidate {
  id: number;
  state: string;
  fitScore: number | null;
  fitBand: string | null;
  firstMatchedAt: Date;
  listing: {
    lifecycle: string;
    candidateDupOfId: number | null;
    savedJob: { status: string } | null;
  };
}

export interface ReviewWindow {
  /** The finished scan the review reads. */
  run: ReviewRun;
  /** Exclusive start; null when no earlier finished scan exists. */
  from: Date | null;
  /** Inclusive end: the scan's finish. */
  to: Date;
}

/**
 * The window of the latest finished scan, given the profile's runs newest
 * first. Null when no scan has finished yet.
 */
export function reviewWindow(runs: readonly ReviewRun[]): ReviewWindow | null {
  const finished = runs
    .filter((r): r is ReviewRun & { finishedAt: Date } => r.finishedAt !== null && isFinished(r.status))
    .sort((a, b) => b.finishedAt.getTime() - a.finishedAt.getTime());
  const latest = finished[0];
  if (!latest) return null;
  return { run: latest, from: finished[1]?.finishedAt ?? null, to: latest.finishedAt };
}

function isFinished(status: string): boolean {
  return (FINISHED_RUN_STATES as readonly string[]).includes(status);
}

export function inWindow(at: Date, window: Pick<ReviewWindow, 'from' | 'to'>): boolean {
  const t = at.getTime();
  return (window.from === null || t > window.from.getTime()) && t <= window.to.getTime();
}

/** Whether a result in the window still waits for the person's decision. */
export function needsDecision(c: ReviewCandidate): boolean {
  if (c.state !== 'NEW') return false;
  if (c.listing.lifecycle !== 'active') return false;
  if (c.listing.candidateDupOfId !== null) return false;
  if (c.listing.savedJob?.status === APPLIED_STATUS) return false;
  return true;
}

/** Best fit first; an unscored result last; then the newest match; then id. */
function byFit(a: ReviewCandidate, b: ReviewCandidate): number {
  const fa = a.fitScore ?? -1;
  const fb = b.fitScore ?? -1;
  return fb - fa || b.firstMatchedAt.getTime() - a.firstMatchedAt.getTime() || a.id - b.id;
}

export interface DailyReview<C extends ReviewCandidate> {
  /** At most REVIEW_LIMIT results, best fit first. */
  cards: C[];
  /** Postings the scan read. */
  scanned: number;
  /** Results first matched in the window, whatever their state now. */
  found: number;
  /** Of those, the ones in a strong band. */
  strong: number;
  /** Of those, the ones in a good or partial band. */
  possible: number;
  /** The rest: weak, without evidence, or not scored yet. */
  other: number;
  /** Results that still wait for a decision (cards plus the ones past the limit). */
  waiting: number;
  finishedAt: Date;
}

export function buildDailyReview<C extends ReviewCandidate>(
  window: ReviewWindow,
  results: readonly C[],
  limit: number = REVIEW_LIMIT,
): DailyReview<C> {
  const found = results.filter((r) => inWindow(r.firstMatchedAt, window));
  const strong = found.filter((r) => r.fitBand !== null && STRONG_BANDS.has(r.fitBand)).length;
  const possible = found.filter((r) => r.fitBand !== null && POSSIBLE_BANDS.has(r.fitBand)).length;
  const waiting = found.filter(needsDecision).sort(byFit);
  return {
    cards: waiting.slice(0, Math.max(0, limit)),
    scanned: window.run.jobsFetched,
    found: found.length,
    strong,
    possible,
    other: found.length - strong - possible,
    waiting: waiting.length,
    finishedAt: window.to,
  };
}
