/*
 * Whether a run that stores new jobs also scores them with AI (ADR 1079), pure.
 *
 * Five things are separate: finding jobs (automatic search), the filters
 * (code, always), AI scoring, alerts and application packs. Scoring here is
 * the automatic kind only: a person pressing "Score these jobs" or
 * Re-classify does not ask this. Switching search on, or connecting an
 * engine, never turns it on by itself.
 */

export interface ScoringFacts {
  /** Automatic search (AppSettings.fetchingEnabled). */
  fetchingEnabled: boolean;
  /** Automatic AI scoring (AppSettings.autoScoring), off on a new install. */
  autoScoring: boolean;
  /** An engine that can score is set up (`ai-runtime.ts:scoringEngineReady`). */
  engineReady: boolean;
}

/** Why a run stores what it reads unscored; null when it scores. */
export type NoScoringReason = 'paused' | 'auto-scoring-off' | 'no-engine';

export function noScoringReason(facts: ScoringFacts): NoScoringReason | null {
  if (!facts.fetchingEnabled) return 'paused';
  if (!facts.autoScoring) return 'auto-scoring-off';
  if (!facts.engineReady) return 'no-engine';
  return null;
}

/** True when the stored settings let a run score at all, before the engine is asked. */
export function mayScoreAutomatically(settings: Pick<ScoringFacts, 'fetchingEnabled' | 'autoScoring'>): boolean {
  return settings.fetchingEnabled && settings.autoScoring;
}
