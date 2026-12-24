import type { KeywordMatcher } from './keyword-matcher';
import { reconcilePrimary, type Discipline } from './core-stack';
import { readKeywords, type MatchKeyword, type PostingBrief } from './prompts';
import { rescoreKeywords } from './rescore';
import { readBreakdown, type ScoreBreakdown } from './score';

/*
 * The one-time correction of comparisons stored before core-stack.ts (PR 259):
 * the same `reconcilePrimary` the matcher now runs at persist time, applied to
 * the stored keyword list, and the number recomputed by rescore.ts. Pure: the
 * script (src/scripts/reprimary-matches.ts) reads, asks this, and writes.
 *
 * Only the `primary` flag moves. Statuses, levels, the person's overrides,
 * evidence and the model's notes stay as stored. A row whose stored number
 * cannot be reproduced from its own keywords is left alone: a re-score there
 * would also move the number for some other, older reason (an evidence grade
 * it predates, a flag rule since), and this correction changes only what the
 * defect changed.
 */

export interface StoredComparison {
  matchScore: number;
  keywords: unknown;
  resumeText: string;
  redFlags: string[];
  breakdown: unknown;
}

/** The figures a page reads off a comparison. */
export interface CeilingFigures {
  score: number;
  ceiling: number;
  primaryPresent: number;
  primaryTotal: number;
}

export type SkipReason =
  /** From before the deterministic score (ADR 0012): there is no breakdown to correct. */
  | 'unscored'
  /** The stored number is not what its own keywords give today: correcting it would move it for another reason too. */
  | 'drift';

export type Correction =
  | { kind: 'skip'; reason: SkipReason }
  | {
      kind: 'unchanged';
      /** Primary marks that stand: engineering ceilings the rule keeps. */
      kept: number;
      /** A technical-priority primary kept only because the posting's discipline could not be read (no brief, or a family the words do not place). */
      undecided: boolean;
    }
  | {
      kind: 'correct';
      /** The list to store: the stored one with the dropped primary flags cleared, nothing else. */
      keywords: MatchKeyword[];
      dropped: string[];
      discipline: Discipline;
      kept: number;
      before: CeilingFigures;
      after: CeilingFigures;
    };

function figures(b: ScoreBreakdown): CeilingFigures {
  return { score: b.score, ceiling: b.ceiling ?? b.score, primaryPresent: b.primaryPresent, primaryTotal: b.primaryTotal };
}

export function planPrimaryCorrection(row: StoredComparison, brief: PostingBrief | null, matcher: KeywordMatcher): Correction {
  const breakdown = readBreakdown(row.breakdown);
  if (!breakdown) return { kind: 'skip', reason: 'unscored' };
  const keywords = readKeywords(row.keywords);
  const core = reconcilePrimary(keywords, brief);
  const kept = core.keywords.filter((k) => k.primary).length;
  if (core.dropped.length === 0) return { kind: 'unchanged', kept, undecided: kept > 0 && core.discipline === 'unknown' };

  const input = { resumeText: row.resumeText, redFlags: row.redFlags, breakdown };
  const baseline = rescoreKeywords(input, keywords, matcher).next;
  const stored = figures(breakdown);
  const same = figures(baseline);
  if (same.score !== row.matchScore || same.ceiling !== stored.ceiling) return { kind: 'skip', reason: 'drift' };

  // The stored list with only the flags cleared: rescoreKeywords' grading is
  // the write path's business (it grades exactly as the baseline just did).
  return {
    kind: 'correct',
    keywords: core.keywords,
    dropped: core.dropped,
    discipline: core.discipline,
    kept,
    before: stored,
    after: figures(rescoreKeywords(input, core.keywords, matcher).next),
  };
}
