/*
 * The first-run wizard's state is derived from data, never stored
 * (docs/onboarding-plan.md §1, principle 2): a step is done when the thing
 * it produces exists. Pure — the route gathers the facts, the page renders
 * the first undone step. Tested in welcome-steps.test.ts.
 */
import { dismissedReasons, filteredReasons, funnelCounts, reasonsText } from '../funnel';
import { t } from '../i18n/t';

// Guided Quick Start: four focused steps that bring a nontechnical user to
// real jobs without requiring an AI key, resume, or terminal commands.
export const WELCOME_STEPS = ['profile', 'place', 'sources', 'search'] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];

/**
 * Steps a person may skip for good: location (searches anywhere/worldwide)
 * and sources (when they want to skip directly to the app). Skipping is
 * stored in AppSettings.welcomeSkipped and counts as done.
 */
export const SKIPPABLE_STEPS = ['place', 'sources'] as const satisfies readonly WelcomeStep[];
export type SkippableStep = (typeof SKIPPABLE_STEPS)[number];

export function isSkippable(step: unknown): step is SkippableStep {
  return typeof step === 'string' && (SKIPPABLE_STEPS as readonly string[]).includes(step);
}

/** About how long each step takes a first-time user, in minutes. */
const STEP_MINUTES = {
  profile: 1,
  place: 1,
  sources: 1,
  search: 1,
} as const satisfies Record<WelcomeStep, number>;

/** A step's place in the wizard, from 1. */
export function stepNumber(step: WelcomeStep): number {
  return WELCOME_STEPS.indexOf(step) + 1;
}

/** The step after this one; null after the last. */
export function nextStep(step: WelcomeStep): WelcomeStep | null {
  return WELCOME_STEPS[WELCOME_STEPS.indexOf(step) + 1] ?? null;
}

/** The step before this one; null before the first. */
export function previousStep(step: WelcomeStep): WelcomeStep | null {
  const i = WELCOME_STEPS.indexOf(step);
  return WELCOME_STEPS[i - 1] ?? null;
}

export interface SetupProgress {
  done: number;
  total: number;
  /** The minutes the steps still undone take, by STEP_MINUTES. */
  minutesLeft: number;
}

/** How far setup has come, for the line above the steps. */
export function setupProgress(steps: readonly { key: WelcomeStep; done: boolean }[]): SetupProgress {
  const undone = steps.filter((s) => !s.done);
  return {
    done: steps.length - undone.length,
    total: steps.length,
    minutesLeft: undone.reduce((sum, s) => sum + STEP_MINUTES[s.key], 0),
  };
}

export interface WelcomeFacts {
  /** At least one AI engine probes usable on this host (optional in Quick Start). */
  aiReady: boolean;
  jobCount: number;
  /** At least one search run was attempted (even if 0 jobs matched). */
  searchAttempted: boolean;
  /** The active profile lists target job titles or required stack. */
  profileReady: boolean;
  /** The primary search says where the candidate lives, or where it hunts (ADR 0032, 0033). */
  placeSet: boolean;
  /** Active sources count. */
  sourcesOn: number;
  /** Career Master confirmed achievements (kept for compatibility). */
  confirmedAchievements: number;
  /** The person saved a schedule (AppSettings.schedule is no longer NULL, user-schedule.ts). */
  routineSet: boolean;
  /** Steps the person skipped for good (only SKIPPABLE_STEPS count). */
  skipped: readonly string[];
  /** Jobs that carry a match score. */
  scoredCount: number;
  setupCompletedAt: Date | null;
}

/**
 * The place step is done once the primary search says where the candidate
 * lives or where it looks. A fresh search says neither (anywhere, remote).
 */
export function placeSet(
  profile: { residence: string | null; countries: readonly string[]; regions: readonly string[] } | null,
): boolean {
  if (profile === null) return false;
  return profile.residence !== null || profile.countries.length > 0 || profile.regions.length > 0;
}

export function stepDone(step: WelcomeStep, f: WelcomeFacts): boolean {
  if (isSkippable(step) && f.skipped.includes(step)) return true;
  switch (step) {
    case 'profile':
      return f.profileReady;
    case 'place':
      return f.placeSet;
    case 'sources':
      return f.searchAttempted;
    case 'search':
      return f.searchAttempted;
  }
}

/**
 * True when a CronRun stats object represents a completed onboarding search
 * (not an unrelated manual search, not cancelled, and not a total failure).
 */
export function isCompletedOnboardingSearch(stats: unknown): boolean {
  if (!stats || typeof stats !== 'object') return false;
  const s = stats as Record<string, unknown>;
  if (s.onboarding !== true) return false;
  if (s.aborted === 1 || s.reason === 'cancelled') return false;
  const sources = typeof s.sources === 'number' ? s.sources : 0;
  const failed = typeof s.sourcesFailed === 'number' ? s.sourcesFailed : 0;
  const fetched = typeof s.fetched === 'number' ? s.fetched : 0;
  if (sources > 0 && failed >= sources && fetched === 0) return false;
  return typeof s.fetched === 'number';
}

/** The first step still to do — stays on 'search' until setupCompletedAt is set so a restart before choosing a schedule resumes Screen 4. */
export function currentStep(f: WelcomeFacts): WelcomeStep | null {
  const undone = WELCOME_STEPS.find((s) => !stepDone(s, f)) ?? null;
  if (undone !== null) return undone;
  return f.setupCompletedAt === null ? 'search' : null;
}

/** `/` sends a fresh install to /welcome until the wizard finishes or is skipped. */
export function needsWelcome(f: Pick<WelcomeFacts, 'setupCompletedAt'>): boolean {
  return f.setupCompletedAt === null;
}

export function isWelcomeStep(value: unknown): value is WelcomeStep {
  return typeof value === 'string' && (WELCOME_STEPS as readonly string[]).includes(value);
}

/** Flash line for a finished "Score the jobs we found" pass, from its CronRun stats. */
export function summarizeScoreRun(stats: Record<string, unknown>): { kind: 'ok' | 'warn'; text: string } {
  const n = (key: string): number => (typeof stats[key] === 'number' ? (stats[key] as number) : 0);
  if (stats.reason === 'blank-profile') {
    return { kind: 'warn', text: t('welcome.scoreRun.skippedBlank') };
  }
  if (stats.reason === 'no-active-profile') {
    return { kind: 'warn', text: t('welcome.scoreRun.skippedNoSearch') };
  }
  const scored = n('reclassified');
  const matches = n('unchanged') + n('promoted');
  const counts = funnelCounts(stats);
  // Why the rest did not match (N2): the winning search's reason, then the base filter's gate.
  const notMatched = reasonsText(dismissedReasons(counts));
  // Each clause is a whole message, with and without its reason; the line is the clauses that apply.
  const parts = [
    notMatched ? t('welcome.scoreRun.scoredWhy', { scored, matches, why: notMatched }) : t('welcome.scoreRun.scored', { scored, matches }),
  ];
  if (n('filterDismissed') > 0) {
    const why = reasonsText(filteredReasons(counts), { total: n('filterDismissed') });
    const set = { n: n('filterDismissed'), why };
    parts.push(why ? t('welcome.scoreRun.setAsideWhy', set) : t('welcome.scoreRun.setAside', set));
  }
  if (n('failed') > 0) {
    const failed = { n: n('failed'), error: typeof stats.lastError === 'string' ? stats.lastError : '' };
    parts.push(failed.error ? t('welcome.scoreRun.failedWhy', failed) : t('welcome.scoreRun.failedCount', failed));
  }
  if (n('remaining') > 0) parts.push(t('welcome.scoreRun.remaining', { n: n('remaining') }));
  return { kind: scored === 0 && n('failed') > 0 ? 'warn' : 'ok', text: `${parts.join('; ')}.` };
}
