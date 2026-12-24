import type { KeywordMatcher } from './keyword-matcher';
import { annotateAliasOnly } from './keyword-anchor';
import { withEvidence } from './evidence';
import { effectiveKeywords } from './keyword-overrides';
import type { MatchKeyword } from './prompts';
import { countableFlags } from './red-flags';
import { scoreMatch, type ScoreBreakdown } from './score';

/*
 * The number a stored comparison gets for a keyword list, with no model call:
 * the arithmetic `store.ts:rescoreMatchKeywords` writes, kept pure so a
 * backfill can ask what a row WOULD score before it writes anything.
 */

export interface RescoreInput {
  /** The text this comparison judged; '' on a row from before the snapshot. */
  resumeText: string;
  redFlags: string[];
  /** The stored breakdown: only its alignment is read. */
  breakdown: ScoreBreakdown;
}

export interface Rescored {
  /** The list as it is stored: graded, the alias-only mark read off the text. */
  keywords: MatchKeyword[];
  next: ScoreBreakdown;
}

export function rescoreKeywords(match: RescoreInput, keywords: MatchKeyword[], matcher: KeywordMatcher): Rescored {
  // Score v6 reads each row's evidence grade; a row written before the grade
  // existed gets it here, off the text this comparison judged (ADR 0058). The
  // alias-only mark is read off the same text, as match.ts reads it: a term a
  // backfill or an edit just made present may be spelled only by an alias (#204).
  const graded =
    match.resumeText === ''
      ? keywords
      : withEvidence(annotateAliasOnly(keywords, match.resumeText, matcher), match.resumeText, matcher);
  // Exactly the pair match.ts scores with: countable flags over the FULL
  // list (a flag restating a keyword gap is already priced by that keyword's
  // zero credit), points over the effective one. Passing the raw
  // `redFlags.length` here charged ten points the analysis never charged, so
  // every keyword edit dragged the score down and "reset" never came back to
  // where it started.
  const flags = countableFlags(match.redFlags, graded, matcher);
  return { keywords: graded, next: scoreMatch(effectiveKeywords(graded), match.breakdown.alignment, flags.counted.length) };
}
