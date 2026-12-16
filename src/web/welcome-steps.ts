/*
 * The first-run wizard's state is derived from data, never stored
 * (docs/onboarding-plan.md §1, principle 2): a step is done when the thing
 * it produces exists. Pure — the route gathers the facts, the page renders
 * the first undone step. Tested in welcome-steps.test.ts.
 */
import { dismissedReasons, filteredReasons, funnelCounts, reasonsText } from '../funnel';
import { t } from '../i18n/t';

// Who you are comes before the test search, then where you look and on what
// terms, then the achievements a resume may claim (Career Master, ADR 1039):
// the search then asks the boards where the profile hunts, and nothing is
// fetched for a search nobody set up. The routine — when the search runs and
// how matches arrive — comes last, once there is something to be told about.
export const WELCOME_STEPS = ['ai', 'profile', 'place', 'career', 'search', 'sources', 'matches', 'routine'] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];

/**
 * The steps a person may skip for good: the search runs without any of them
 * (it looks anywhere, the resume side reads the resume alone, and the default
 * schedule searches every hour and alerts at once). Skipping one is
 * stored (AppSettings.welcomeSkipped) and counts as done. Every other step's
 * Skip only moves on, and the step stays open.
 */
export const SKIPPABLE_STEPS = ['place', 'career', 'routine'] as const satisfies readonly WelcomeStep[];
export type SkippableStep = (typeof SKIPPABLE_STEPS)[number];

export function isSkippable(step: unknown): step is SkippableStep {
  return typeof step === 'string' && (SKIPPABLE_STEPS as readonly string[]).includes(step);
}

/** How many achievements the career step asks the person to confirm. */
export const CAREER_GOAL = 3;
/** The Career Master kinds the step offers: what a resume bullet claims (career/model.ts:ITEM_KINDS). */
export const CAREER_STEP_KINDS = ['achievement', 'metric', 'project'] as const;

/** About how long each step takes a first-time user, in minutes — the figure the progress line adds up. */
export const STEP_MINUTES = {
  ai: 2,
  profile: 2,
  place: 2,
  career: 3,
  search: 2,
  sources: 1,
  matches: 2,
  routine: 1,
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
  /** At least one AI engine probes usable on this host. */
  aiReady: boolean;
  jobCount: number;
  /** The active profile lists a required stack or role types (issue #50). */
  profileReady: boolean;
  /** The primary search says where the candidate lives, or where it hunts (ADR 0032, 0033). */
  placeSet: boolean;
  /** Career Master items the person confirmed that are achieved results (career/model.ts:usableAsResumeFact). */
  confirmedAchievements: number;
  /** Achieved-result drafts still waiting for the person's word. */
  achievementsWaiting: number;
  /** The person saved a schedule (AppSettings.schedule is no longer NULL, user-schedule.ts). */
  routineSet: boolean;
  /** Steps the person skipped for good (only SKIPPABLE_STEPS count). */
  skipped: readonly string[];
  /** Jobs that carry a match score. */
  scoredCount: number;
  /** Sources that fit the running searches and are not on yet (#148). */
  sourcesWaiting: number;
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

/**
 * The career step is done at CAREER_GOAL confirmed achievements, or with at
 * least one once nothing achieved is left to confirm (a short career source).
 */
export function careerDone(f: Pick<WelcomeFacts, 'confirmedAchievements' | 'achievementsWaiting'>): boolean {
  return f.confirmedAchievements >= CAREER_GOAL || (f.confirmedAchievements > 0 && f.achievementsWaiting === 0);
}

export function stepDone(step: WelcomeStep, f: WelcomeFacts): boolean {
  if (isSkippable(step) && f.skipped.includes(step)) return true;
  switch (step) {
    case 'ai':
      return f.aiReady;
    case 'search':
      return f.jobCount > 0;
    case 'profile':
      return f.profileReady;
    case 'place':
      return f.placeSet;
    case 'career':
      return careerDone(f);
    case 'sources':
      // Skippable: a US search has nothing to add, and a user who went on to
      // score matches has passed it — neither should be nagged about it.
      return f.sourcesWaiting === 0 || f.scoredCount > 0;
    case 'matches':
      return f.scoredCount > 0;
    case 'routine':
      return f.routineSet;
  }
}

/** The first step still to do — null once every step is done. */
export function currentStep(f: WelcomeFacts): WelcomeStep | null {
  return WELCOME_STEPS.find((s) => !stepDone(s, f)) ?? null;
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
