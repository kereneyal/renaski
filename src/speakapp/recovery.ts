/*
 * What to offer after an answer was cut off (pure). A cut-off reply is not
 * retried on the engine that cut it off, and nothing is spent unless the
 * person asks: this only names one engine that did not run, and refuses once
 * the allowance for this recording is spent. The engine that failed is the
 * one the chain reported (`AiCallRequest.onAttempt`), never a guess from the
 * order of the chain.
 */
import type { AiProviderId } from '../ai-engine';
import type { SpeakAppDebriefFailure } from './debrief';

/** Paid recovery attempts the person may authorise per recording (per process: a restart forgets them). */
export const RECOVERY_LIMIT = 1;

export type RecoveryPlan =
  | { ok: true; engine: AiProviderId }
  | { ok: false; why: 'not-cut-off' | 'engine-unknown' | 'no-alternative' | 'budget-exhausted' };

export function planRecovery(input: {
  reason: SpeakAppDebriefFailure;
  /** The engine whose reply was cut off, as the chain reported it. */
  cutOffEngine: AiProviderId | undefined;
  /** Every engine the chain actually ran for the call. */
  tried: readonly AiProviderId[];
  /** The engines usable for the task now. */
  chain: readonly AiProviderId[];
  used: number;
  limit?: number;
}): RecoveryPlan {
  if (input.reason !== 'cut-off') return { ok: false, why: 'not-cut-off' };
  if (input.used >= (input.limit ?? RECOVERY_LIMIT)) return { ok: false, why: 'budget-exhausted' };
  if (!input.cutOffEngine) return { ok: false, why: 'engine-unknown' };
  const ran = new Set<AiProviderId>([...input.tried, input.cutOffEngine]);
  // Engines behind the one that was cut off come first: those in front of it were skipped (cooling, not set up) or failed already.
  const after = input.chain.slice(input.chain.indexOf(input.cutOffEngine) + 1);
  const next = [...after, ...input.chain].find((id) => !ran.has(id));
  return next ? { ok: true, engine: next } : { ok: false, why: 'no-alternative' };
}
