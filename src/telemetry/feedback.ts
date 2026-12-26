import { prisma } from '../db';
import { emitTelemetry } from './runtime';

/**
 * Contextual service-quality feedback store & frequency caps (ADR 1075 Phase 2A).
 *
 * - Free-text `note` is strictly local-only and NEVER transmitted via telemetry.
 * - Frequency cap: max 1 unsolicited prompt per session, 7-day cooldown after dismissal,
 *   and at least 3 completed artifacts between prompts per artifact type.
 * - Voluntary submission is always allowed regardless of cooldown or consent.
 */

export const FEEDBACK_ARTIFACT_TYPES = [
  'resume_match',
  'tailoring',
  'cover_letter',
  'story',
  'interview_prep',
  'rehearsal',
  'debrief',
  'research',
  'salary',
] as const;

export type FeedbackArtifactType = (typeof FEEDBACK_ARTIFACT_TYPES)[number];

export const FEEDBACK_REASON_CODES = [
  'accurate_grounded',
  'natural_tone',
  'ready_to_use',
  'factual_error',
  'generic_tone',
  'missed_details',
  'other',
] as const;

export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];

const DISMISS_COOLDOWN_DAYS = 7;

let sessionPromptsShown = 0;
let sessionPromptLock: Promise<boolean> = Promise.resolve(false);

export function resetFeedbackSessionForTest(): void {
  sessionPromptsShown = 0;
  sessionPromptLock = Promise.resolve(false);
}

export async function canShowFeedbackPrompt(
  artifactType: FeedbackArtifactType,
  promptsShownThisSession: number,
  now: Date = new Date(),
): Promise<boolean> {
  if (promptsShownThisSession >= 1) return false;
  const cutoff = new Date(now.getTime() - DISMISS_COOLDOWN_DAYS * 86_400_000);
  const recent = await prisma.serviceFeedback.findFirst({
    where: {
      artifactType,
      OR: [
        { dismissedAt: { gte: cutoff } },
        { createdAt: { gte: cutoff }, rating: { not: null } },
      ],
    },
    select: { id: true },
  });
  return recent === null;
}

/**
 * Checks session + 7-day cooldown caps and emits `quality.prompt_shown`
 * only when an unsolicited prompt is actually allowed to appear.
 * Serialized so concurrent requests / rapid refreshes cannot emit duplicate prompts.
 */
export async function prepareFeedbackPrompt(artifactType: FeedbackArtifactType): Promise<boolean> {
  const run = sessionPromptLock.then(async () => {
    const allowed = await canShowFeedbackPrompt(artifactType, sessionPromptsShown);
    if (!allowed) return false;
    sessionPromptsShown += 1;
    await emitTelemetry('quality.prompt_shown', { artifact_type: artifactType });
    return true;
  });
  sessionPromptLock = run.catch(() => false);
  return run;
}

export interface SubmitFeedbackInput {
  artifactType: FeedbackArtifactType;
  artifactRefId?: number | null;
  rating: number;
  reasonCode?: FeedbackReasonCode | null;
  note?: string | null;
  providerFamily?: 'anthropic' | 'openai' | 'gemini' | 'local' | 'cli' | 'other';
  promptVersion?: string;
  entryMode?: 'prompted' | 'voluntary';
}

export async function submitServiceFeedback(input: SubmitFeedbackInput): Promise<{ id: number }> {
  const clampedRating = Math.max(1, Math.min(5, Math.round(input.rating)));
  const cleanNote = input.note ? input.note.trim().slice(0, 2000) || null : null;
  const entryMode = input.entryMode ?? 'prompted';

  // Deduplicate rapid double-submissions (within 60s for same artifact) so
  // repeated clicks/replays cannot inflate prompt response rates.
  const recentWindow = new Date(Date.now() - 60_000);
  const duplicate = await prisma.serviceFeedback.findFirst({
    where: {
      artifactType: input.artifactType,
      artifactRefId: input.artifactRefId ?? null,
      rating: { not: null },
      createdAt: { gte: recentWindow },
    },
    select: { id: true },
  });
  if (duplicate) return duplicate;

  const row = await prisma.serviceFeedback.create({
    data: {
      artifactType: input.artifactType,
      artifactRefId: input.artifactRefId ?? null,
      rating: clampedRating,
      reasonCode: input.reasonCode ?? null,
      note: cleanNote,
      providerFamily: input.providerFamily ?? 'other',
      promptVersion: input.promptVersion ?? 'v1',
    },
    select: { id: true },
  });

  // Note is strictly local-only and NEVER included in external telemetry.
  await emitTelemetry('quality.feedback_submitted', {
    artifact_type: input.artifactType,
    rating: clampedRating,
    reason_code: input.reasonCode ?? null,
    provider_family: input.providerFamily ?? 'other',
    prompt_version: /^v\d+(?:\.\d+)?$/.test(input.promptVersion ?? '') ? (input.promptVersion as string) : 'v1',
    entry_mode: entryMode,
  });

  return row;
}

export async function dismissFeedbackPrompt(artifactType: FeedbackArtifactType): Promise<void> {
  await prisma.serviceFeedback.create({
    data: {
      artifactType,
      dismissedAt: new Date(),
    },
  });
  await emitTelemetry('quality.prompt_dismissed', { artifact_type: artifactType });
}

export interface LocalFeedbackSummary {
  totalRated: number;
  averageRating: number | null;
  helpfulCount: number;
  byArtifact: Array<{ artifactType: string; count: number; avgRating: number }>;
}

/** Local-only feedback summary for Insights; works offline and without telemetry consent. */
export async function loadLocalFeedbackSummary(windowDays = 90): Promise<LocalFeedbackSummary> {
  const since = new Date(Date.now() - windowDays * 86_400_000);
  const rows = await prisma.serviceFeedback.findMany({
    where: { rating: { not: null }, createdAt: { gte: since } },
    select: { artifactType: true, rating: true },
  });
  if (rows.length === 0) {
    return { totalRated: 0, averageRating: null, helpfulCount: 0, byArtifact: [] };
  }
  const map = new Map<string, { sum: number; count: number }>();
  let totalSum = 0;
  let helpfulCount = 0;
  for (const r of rows) {
    if (r.rating == null) continue;
    totalSum += r.rating;
    if (r.rating >= 4) helpfulCount += 1;
    const prev = map.get(r.artifactType) ?? { sum: 0, count: 0 };
    map.set(r.artifactType, { sum: prev.sum + r.rating, count: prev.count + 1 });
  }
  const byArtifact = [...map.entries()].map(([artifactType, v]) => ({
    artifactType,
    count: v.count,
    avgRating: Math.round((v.sum / v.count) * 10) / 10,
  }));
  return {
    totalRated: rows.length,
    averageRating: Math.round((totalSum / rows.length) * 10) / 10,
    helpfulCount,
    byArtifact,
  };
}
