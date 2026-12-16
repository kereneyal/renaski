import type { SpeakAppRecording } from './model';
import type { InterviewIntelligenceBrief, SpeakAppDebrief, SpeakAppDebriefFailure } from './debrief';

export interface SpeakAppReview {
  recording: SpeakAppRecording;
  transcript: string;
  complete: boolean;
  readAt: Date;
}

let recordings: SpeakAppRecording[] = [];
let cursor: string | null = null;
let review: SpeakAppReview | null = null;
let debrief: (SpeakAppDebrief & { roundId: number }) | null = null;
/** The optional second stage, beside the draft it belongs to. In process memory like the draft; never saved. */
export type SpeakAppIntelligenceState =
  | { roundId: number; status: 'ready'; intelligence: InterviewIntelligenceBrief | null; model: string }
  | { roundId: number; status: 'failed'; reason: SpeakAppDebriefFailure };
let intelligence: SpeakAppIntelligenceState | null = null;
/** The core draft's last failure, for the round it was asked for, until a draft or a new review replaces it. */
let coreFailure: { roundId: number; reason: SpeakAppDebriefFailure } | null = null;
let refreshFailed = false;
let recoveryOffer: SpeakAppRecoveryOffer | null = null;
/**
 * Paid recoveries already spent, by recording (`recordingRef`, a hash). Kept in process memory only:
 * a new Review, a disconnect or a reconnect does not reset it, a restart does (nothing is stored,
 * so no migration). Nothing is ever evicted: a full ledger refuses every further recovery for a
 * recording it does not know, so the cap can only stop recoveries, never allow extra ones.
 */
const recoveryUsedBy = new Map<string, number>();
export const RECOVERY_LEDGER_MAX = 500;

/** The one engine a cut-off draft may be tried on, once the person asks. Gone with the review or a restart. */
export interface SpeakAppRecoveryOffer { roundId: number; engine: string; engineLabel: string }

export const setSpeakAppRecordings = (rows: SpeakAppRecording[], next: string | null): void => { recordings = rows; cursor = next; };
export const speakAppRecordings = (): readonly SpeakAppRecording[] => recordings;
export const speakAppCursor = (): string | null => cursor;
export const setSpeakAppReview = (value: SpeakAppReview): void => { review = value; debrief = null; intelligence = null; coreFailure = null; recoveryOffer = null; };
export const speakAppRecoveryOffer = (): SpeakAppRecoveryOffer | null => recoveryOffer;
export const setSpeakAppRecoveryOffer = (offer: SpeakAppRecoveryOffer | null): void => { recoveryOffer = offer; };
/** How many paid recovery attempts this recording has already been given in this process. */
export const speakAppRecoveryUsed = (ref: string): number => {
  const used = recoveryUsedBy.get(ref);
  if (used !== undefined) return used;
  // Fail closed: a recording the full ledger cannot hold counts as spent.
  return recoveryUsedBy.size >= RECOVERY_LEDGER_MAX ? Number.MAX_SAFE_INTEGER : 0;
};
export const consumeSpeakAppRecovery = (ref: string): void => {
  if (recoveryUsedBy.has(ref) || recoveryUsedBy.size < RECOVERY_LEDGER_MAX) recoveryUsedBy.set(ref, (recoveryUsedBy.get(ref) ?? 0) + 1);
  recoveryOffer = null;
};
export const speakAppReview = (): SpeakAppReview | null => review;
// A new core draft replaces what the old one's intelligence was read from, so the old brief goes with it.
export const setSpeakAppDebrief = (value: SpeakAppDebrief & { roundId: number }): void => { debrief = value; intelligence = null; coreFailure = null; };
export const setSpeakAppIntelligence = (value: SpeakAppIntelligenceState): void => { intelligence = value; };
export const speakAppIntelligence = (): SpeakAppIntelligenceState | null => intelligence;
export const setSpeakAppCoreFailure = (value: { roundId: number; reason: SpeakAppDebriefFailure } | null): void => { coreFailure = value; };
export const speakAppCoreFailure = (): { roundId: number; reason: SpeakAppDebriefFailure } | null => coreFailure;
export const speakAppDebrief = (): (SpeakAppDebrief & { roundId: number }) | null => debrief;
export const clearSpeakAppDebrief = (): void => { debrief = null; intelligence = null; coreFailure = null; };
/** Whether the person's last Refresh failed: what Today can say without asking SpeakApp anything. Gone on restart. */
export const setSpeakAppRefreshFailed = (failed: boolean): void => { refreshFailed = failed; };
export const speakAppRefreshFailed = (): boolean => refreshFailed;
export const clearSpeakAppSession = (): void => { recordings = []; cursor = null; review = null; debrief = null; intelligence = null; coreFailure = null; refreshFailed = false; recoveryOffer = null; };
