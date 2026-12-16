import type { ClaudeClassification } from './types';

/**
 * Guards against classifying with a blank profile (issue #50): when the
 * active profile constrains nothing, the base filter's title gate turns off
 * and the classifier prompt loses every stack rule, so it scores generic
 * job quality — 90+ for roles the candidate can't do. Pure module; the
 * worker, the classifier and the settings routes all decide through it.
 */

/**
 * How many searches may run at once (ADR 0028). Not a model limit — replies
 * stayed complete and discriminating through 12 — but a user-experience one:
 * per-posting latency grows ~0.6 s and output ~100 tokens per search, and
 * eight is where a "Fetch now" still feels immediate.
 */
export const MAX_ACTIVE_PROFILES = 8;

/** Red flag stamped on classifications made against a truly blank profile. */
export const NO_PROFILE_STACK_FLAG = 'no-profile-stack';

/** A score produced with neither stack nor role types to match cannot exceed this. */
export const NO_STACK_FIT_CAP = 50;

/** The two fields every guard decision is based on. */
export interface GuardableProfile {
  stackRequired: string[];
  roleTypes: string[];
}

function hasEntries(list: string[]): boolean {
  return list.some((s) => s.trim().length > 0);
}

/**
 * True when the profile has no required stack AND no role types — nothing
 * for `passesBaseFilter` or the classifier to gate on. Blank profiles are
 * never auto-activated, refuse manual activation, and make the worker skip
 * classification + alerts for the tick.
 */
export function isBlankProfile(profile: GuardableProfile): boolean {
  return !hasEntries(profile.stackRequired) && !hasEntries(profile.roleTypes);
}

/**
 * Post-parse clamp for a truly blank profile. A role-based search legitimately
 * needs no required technical stack; only a profile with neither stack nor
 * role types has no useful matching constraint. The flag survives
 * priority-rule boosts, and the alert path skips any job carrying it.
 */
export function capFitForMissingStack(
  c: ClaudeClassification,
  profile: GuardableProfile,
): ClaudeClassification {
  if (!isBlankProfile(profile)) return c;
  const fitScore = Math.min(c.fit_score, NO_STACK_FIT_CAP);
  const breakdown =
    c.breakdown && fitScore < c.fit_score
      ? { ...c.breakdown, uncappedScore: c.breakdown.score, score: fitScore, cap: 'no-profile-stack' as const }
      : c.breakdown;
  return {
    ...c,
    fit_score: fitScore,
    ...(breakdown && { breakdown }),
    red_flags: c.red_flags.includes(NO_PROFILE_STACK_FLAG)
      ? c.red_flags
      : [...c.red_flags, NO_PROFILE_STACK_FLAG],
  };
}
