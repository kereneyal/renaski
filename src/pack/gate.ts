import { t } from '../i18n/t';
import type { MatchHardRequirement } from '../resume/prompts';
import type { ScoreBreakdown } from '../resume/score';

/*
 * Where preparing an application stops, and why. Pure — each step's stored
 * result in, a stop or nothing out. The steps run cheapest first, so a stop
 * is also what was not paid for: a posting that closed costs no AI, and a
 * resume that cannot reach the floor is never researched on the web.
 *
 * A classifier fit says the posting suits the SEARCH; none of these is about
 * that. They ask the three things a person would before spending an evening:
 * is it still open, can this resume get there, is the company real.
 */

/** The steps of preparing one application, in the order they run. */
export const PREPARE_STEPS = ['liveness', 'brief', 'match', 'verify', 'tailor', 'rejudge', 'document', 'letter'] as const;
export type PrepareStep = (typeof PREPARE_STEPS)[number];

/**
 * The score editing should be able to reach before a pack is prepared on its
 * own. A recommendation, not a verdict on the posting: the person can prepare
 * the pack anyway (`ceilingFloor`), and then only this floor is lifted.
 */
export const DEFAULT_MIN_CEILING = 75;

/**
 * The floor one run applies: the recommended one, or none when the person
 * chose "Prepare it anyway". Only the ceiling moves: a closed posting, a
 * failed hard requirement and a fake company still stop the pack, and the
 * edits are held to what the resume backs whatever the score (policy.ts).
 */
export function ceilingFloor(waived: boolean): number {
  return waived ? 0 : DEFAULT_MIN_CEILING;
}

export const PACK_STOPS = ['closed', 'failed-gate', 'low-ceiling', 'fake', 'skip'] as const;
export type PackStop = (typeof PACK_STOPS)[number];

export interface Stop {
  stop: PackStop;
  why: string;
}

/** What becomes of one run of the runner (jobs/pack-job.ts). */
export type RunVerdict = 'requeue' | 'failed' | 'stopped' | 'ready';

/**
 * What a run comes to. A run the worker's shutdown cut into is not an answer
 * about the posting, whatever it returned: a company check killed mid-call
 * reads as "not checked", and the pack would end ready and be announced
 * without it. It goes back in the queue — the comparison and the check it
 * did finish are stored, and the next run reuses them.
 */
export function runVerdict(run: { stopping: boolean; error: string | null; stopped: boolean; made: boolean }): RunVerdict {
  if (run.stopping) return 'requeue';
  if (run.error !== null) return 'failed';
  if (run.stopped) return 'stopped';
  return run.made ? 'ready' : 'failed';
}

/** The free check before any AI: only a posting known to be gone stops; "uncertain" goes on. */
export function livenessStop(result: { liveness: string; label: string }): Stop | null {
  return result.liveness === 'expired' ? { stop: 'closed', why: result.label } : null;
}

/**
 * After the comparison: a requirement the posting gates on and the resume
 * fails, or a ceiling under the floor — the score with every claimable
 * keyword written in (score.ts), so what no edit can change.
 */
export function compareStop(input: {
  breakdown: ScoreBreakdown;
  hard: MatchHardRequirement[];
  minCeiling: number;
}): Stop | null {
  const failed = input.hard.find((h) => h.status === 'fail');
  if (failed) {
    return { stop: 'failed-gate', why: failed.note ? `${failed.requirement} — ${failed.note}` : failed.requirement };
  }
  const { breakdown } = input;
  const ceiling = breakdown.ceiling ?? breakdown.score;
  if (ceiling >= input.minCeiling) return null;
  const why =
    breakdown.primaryPresent < breakdown.primaryTotal
      ? t('pack.why.lowCeilingCore', { ceiling, floor: input.minCeiling, present: breakdown.primaryPresent, total: breakdown.primaryTotal })
      : t('pack.why.lowCeiling', { ceiling, floor: input.minCeiling });
  return { stop: 'low-ceiling', why };
}

/** After the web check: a fake, or a posting the check says to skip (dead, re-posted for months). */
export function verifyStop(v: { verdict: string; recommendation: string; summary: string }): Stop | null {
  if (v.verdict === 'fake') return { stop: 'fake', why: v.summary };
  if (v.recommendation === 'skip') return { stop: 'skip', why: v.summary };
  return null;
}

export type Reassessment =
  /** The stored stop still says what the corrected comparison says. */
  | { kind: 'same' }
  /** Still under the floor, at another number: the sentence is written again. */
  | { kind: 'why'; why: string }
  /** The ceiling clears the floor now: the stop is lifted, nothing is prepared. */
  | { kind: 'cleared'; why: string };

/**
 * A pack stopped on a low ceiling, read again against a corrected comparison
 * (scripts/reprimary-matches.ts). The gate is the same `compareStop` the run
 * asked; only its numbers changed. A cleared stop does not make a pack: the
 * row stays `stopped` with no stop and says so, and the person prepares it.
 */
export function reassessCeilingStop(
  pack: { stop: string | null; why: string | null },
  input: { breakdown: ScoreBreakdown; hard: MatchHardRequirement[]; minCeiling: number },
): Reassessment {
  if (pack.stop !== 'low-ceiling') return { kind: 'same' };
  const now = compareStop(input);
  if (now === null) {
    const ceiling = input.breakdown.ceiling ?? input.breakdown.score;
    return { kind: 'cleared', why: t('pack.why.reassessed', { ceiling, floor: input.minCeiling }) };
  }
  if (now.stop !== 'low-ceiling' || now.why === pack.why) return { kind: 'same' };
  return { kind: 'why', why: now.why };
}
