/*
 * Application readiness per job: in one place, what is already prepared for a
 * posting and what is still missing — before the person applies, which this
 * product never does for them. The next action is always a LOCAL screen
 * (Compare / Tailor / Review); nothing here submits, sends, or opens an
 * employer's site.
 *
 * Pure, and built only from state the system already stored — a comparison
 * exists, a tailored resume file is kept, which must-haves the resume cannot
 * yet back. Nothing is inferred and no item is marked done on an assumption
 * (criterion 3/6): each computed item mirrors a concrete stored record. The
 * person's own manual prep marks are the job's tasks and live apart from these
 * (job-readiness-card.tsx). Tested in readiness.test.ts.
 */

import { JobStatus } from '../generated/prisma/client';
import { t } from '../i18n/t';
import { nextLocalStep, type ShortlistAction } from './jobs-shortlist';

/** The four system-computed checklist items, in the order they are shown. */
const READINESS_KEYS = ['compared', 'tailored', 'saved', 'mustHaves'] as const;
export type ReadinessKey = (typeof READINESS_KEYS)[number];

/**
 * How a computed item reads:
 * - `done`: a stored record proves it (green tick).
 * - `pending`: not done yet, nothing wrong (open circle).
 * - `attention`: done enough to judge, but something needs the person — the
 *   must-haves the resume still cannot back.
 */
export type ReadinessState = 'done' | 'pending' | 'attention';

export interface ReadinessItem {
  key: ReadinessKey;
  state: ReadinessState;
  /** For `mustHaves` in `attention`: the unmet must-have terms, the posting's own words. */
  terms: string[];
}

/** Everything the system knows that feeds the computed checklist. */
export interface ReadinessInput {
  status: JobStatus;
  /** A non-draft comparison exists for this job. */
  hasComparison: boolean;
  /** A tailored resume was started for this job — an application pack, or a resume document kept here. */
  tailorStarted: boolean;
  /** A tailored resume FILE is saved — a ready pack file, an approved/sent resume document, or the recorded applied resume. */
  resumeFileSaved: boolean;
  /** The latest comparison's must-have terms the resume cannot yet back (jobs-shortlist.ts:unmetMustHaves). */
  mustHaveGaps: readonly string[];
}

export interface Readiness {
  /** False once the job is applied to or dismissed — nothing to prepare, and no CTA (criterion 6). */
  show: boolean;
  items: ReadinessItem[];
  /** The one local next step, or null when there is nothing left to do locally. */
  next: ShortlistAction | null;
}

/** A job the person can no longer prepare to apply to shows no readiness checklist. */
function closedToPrep(status: JobStatus): boolean {
  return status === JobStatus.APPLIED || status === JobStatus.DISMISSED;
}

function mustHaveState(input: ReadinessInput): ReadinessState {
  // Unknown until a comparison has read the posting's requirements.
  if (!input.hasComparison) return 'pending';
  return input.mustHaveGaps.length > 0 ? 'attention' : 'done';
}

/**
 * The single next local action (criterion 5): compare first, then tailor while
 * anything is unfinished or a must-have is still unmet, else a final review
 * before the person applies on their own. Never an outward action.
 */
function readinessNext(jobId: number, input: ReadinessInput): ShortlistAction | null {
  if (!input.hasComparison) return nextLocalStep(jobId, false);
  const unmet = input.mustHaveGaps.length > 0;
  if (!input.resumeFileSaved || unmet) return nextLocalStep(jobId, true);
  return { label: t('readiness.action.review'), href: `/jobs/${jobId}?tab=match` };
}

/**
 * Map the stored signals into the readiness checklist. Pure: the same input
 * always gives the same items, and every `done` stands on a record the caller
 * read, never on a guess.
 */
export function buildReadiness(jobId: number, input: ReadinessInput): Readiness {
  if (closedToPrep(input.status)) return { show: false, items: [], next: null };
  const items: ReadinessItem[] = [
    { key: 'compared', state: input.hasComparison ? 'done' : 'pending', terms: [] },
    { key: 'tailored', state: input.tailorStarted ? 'done' : 'pending', terms: [] },
    { key: 'saved', state: input.resumeFileSaved ? 'done' : 'pending', terms: [] },
    { key: 'mustHaves', state: mustHaveState(input), terms: [...input.mustHaveGaps] },
  ];
  return { show: true, items, next: readinessNext(jobId, input) };
}
