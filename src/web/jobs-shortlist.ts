/*
 * The practical shortlist on /jobs: the open postings most worth acting on
 * next, each with why it is worth your time, the real things in the way, and
 * the one LOCAL next step — compare the resume, or tailor it. Never "apply" or
 * "send": this product does nothing to a posting on the person's behalf.
 *
 * Pure, and built only from a verdict the search already scored — the fit, the
 * matched stack, whether the place fits, the priority flags and the apply-link
 * flags. Nothing is invented and no model prose is shown (a summary is the
 * model's English words; the reasons here are the structured facts behind the
 * number). Tested in jobs-shortlist.test.ts.
 */

import { t } from '../i18n/t';
import { effectiveRequirement } from '../resume/keyword-overrides';
import type { MatchKeyword } from '../resume/prompts';
import { isTitleKeyword } from '../resume/title-keyword';
import { techLabel } from './tech-label';

/** Apply-link flags (apply-link.ts) that make a posting hard to act on. */
const BROKEN_APPLY_FLAGS = new Set(['apply-url-missing', 'apply-url-unusable', 'apply-url-not-an-application']);
/** A fit at or above this reads as an excellent match, not merely a strong one. */
const EXCELLENT_FIT = 85;
/** How many matched-stack terms a reason names before it says "+N more". */
const STACK_SHOWN = 3;
/** How many unmet must-have terms a card names before it says "+N more". */
const MUST_HAVE_SHOWN = 3;
/**
 * A must-have is "unconfirmed" when the comparison could not stand it on the
 * resume: the model is waiting on the person (ask_user) or the resume's own
 * facts do not back it (cannot_claim). `present` and `add` are both already
 * backed — `add` means the facts evidence it, it is only unwritten — so neither
 * is a gap to raise before the person picks what to focus on.
 */
const UNCONFIRMED_STATUSES = new Set<MatchKeyword['status']>(['ask_user', 'cannot_claim']);

/**
 * The must-have terms a stored comparison left unconfirmed, strongest-sorted by
 * the order they were stored, deduped by spelling and capped. The posting's own
 * title is never one: a title is nothing to have or lack (ADR 0044,
 * title-keyword.ts), and the user's re-levelling is honoured through
 * `effectiveRequirement`. These are the posting's own words — DATA, shown
 * verbatim and never translated — not model prose.
 */
export function unmetMustHaves(keywords: readonly MatchKeyword[], jobTitle: string | null, limit = MUST_HAVE_SHOWN): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const k of keywords) {
    if (effectiveRequirement(k) !== 'must') continue;
    if (!UNCONFIRMED_STATUSES.has(k.status)) continue;
    if (isTitleKeyword(k, jobTitle)) continue;
    const key = k.term.trim().toLowerCase();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    terms.push(k.term.trim());
  }
  return terms.slice(0, Math.max(0, limit));
}

export interface ShortlistInput {
  id: number;
  title: string;
  /** Who hires, already resolved by the caller (companyForPage); may be null. */
  company: string | null;
  fitScore: number;
  /** This search's own minimum fit: a posting under it is not on the shortlist. */
  focusFloor: number;
  locationMatch: boolean;
  /** The posting's stack terms this candidate has, as stored. */
  techMatch: string[];
  redFlags: string[];
  /** A priority rule of this search lifted the score. */
  priorityFlagged: boolean;
  /** A stored resume comparison exists for this posting. */
  hasComparison: boolean;
  /**
   * Must-have terms this posting's latest comparison left unconfirmed, already
   * extracted by the caller (unmetMustHaves). Empty when there is no comparison
   * yet or nothing is open; these are the posting's own words, shown verbatim.
   */
  mustHaveGaps: string[];
}

export interface ShortlistAction {
  label: string;
  /** A page on this machine; never an outward action. */
  href: string;
}

export interface ShortlistEntry {
  id: number;
  title: string;
  company: string | null;
  fitScore: number;
  /** Why it is worth focusing, strongest first (1–3). */
  reasons: string[];
  /** Real things in the way, from structured flags only (may be empty). */
  blockers: string[];
  /**
   * Must-have terms the latest comparison could not stand on the resume — the
   * posting's own words, shown verbatim as data, never translated (may be empty,
   * and empty with no comparison yet).
   */
  missing: string[];
  /** The single local next step. */
  action: ShortlistAction;
}

function reasonsFor(row: ShortlistInput): string[] {
  const reasons: string[] = [
    row.fitScore >= EXCELLENT_FIT ? t('shortlist.reason.excellent', { fit: row.fitScore }) : t('shortlist.reason.strong', { fit: row.fitScore }),
  ];
  if (row.techMatch.length > 0) {
    const shown = row.techMatch.slice(0, STACK_SHOWN).map(techLabel);
    const stack = shown.join(', ');
    const extra = row.techMatch.length - shown.length;
    // Two whole messages, never one glued from pieces (i18n rule): with and without the "+N more".
    reasons.push(extra > 0 ? t('shortlist.reason.stackMore', { stack, more: extra }) : t('shortlist.reason.stack', { stack }));
  }
  if (row.locationMatch) reasons.push(t('shortlist.reason.location'));
  else if (row.priorityFlagged) reasons.push(t('shortlist.reason.priority'));
  return reasons.slice(0, 3);
}

function blockersFor(row: ShortlistInput): string[] {
  const blockers: string[] = [];
  if (!row.locationMatch) blockers.push(t('shortlist.blocker.location'));
  if (row.redFlags.some((flag) => BROKEN_APPLY_FLAGS.has(flag))) blockers.push(t('shortlist.blocker.applyLink'));
  return blockers;
}

/**
 * The one local next step for a posting: compare the resume with it, or tailor
 * the resume once a comparison exists. A page on this machine, never an outward
 * action — the same decision the shortlist and the single job page both show.
 */
export function nextLocalStep(jobId: number, hasComparison: boolean): ShortlistAction {
  return hasComparison
    ? { label: t('shortlist.action.tailor'), href: `/jobs/${jobId}/target` }
    : { label: t('shortlist.action.compare'), href: `/jobs/${jobId}?tab=match` };
}

function actionFor(row: ShortlistInput): ShortlistAction {
  return nextLocalStep(row.id, row.hasComparison);
}

/**
 * The shortlist: postings that clear their search's floor, the place-fit ones
 * first and the best fit within that, capped at `limit`. A caller passes only
 * open, undismissed postings — status is not re-decided here.
 */
export function buildShortlist(rows: readonly ShortlistInput[], limit: number): ShortlistEntry[] {
  return rows
    .filter((row) => row.fitScore >= row.focusFloor)
    .sort((a, b) => Number(b.locationMatch) - Number(a.locationMatch) || b.fitScore - a.fitScore || a.id - b.id)
    .slice(0, Math.max(0, limit))
    .map((row) => ({
      id: row.id,
      title: row.title,
      company: row.company,
      fitScore: row.fitScore,
      reasons: reasonsFor(row),
      blockers: blockersFor(row),
      missing: row.mustHaveGaps.slice(0, MUST_HAVE_SHOWN),
      action: actionFor(row),
    }));
}
