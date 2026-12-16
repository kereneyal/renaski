/*
 * Pure Assisted-Apply Safety Foundation (Phase D).
 *
 * Guarantees:
 * - Zero external network calls, zero ATS login, zero browser automation, zero real submissions.
 * - `SUBMITTED` is intentionally NOT a valid state until external submission is separately approved.
 * - Draft/inferred Career Master facts are never used as confirmed answers.
 * - Every answer cites its source or is marked `requiresUserInput: true`.
 */

import { createHash } from 'node:crypto';

export const ASSISTED_APPLY_STATES = [
  'DRAFT',
  'READY_FOR_REVIEW',
  'BLOCKED',
  'APPROVED_FOR_MANUAL_SUBMISSION',
  'EXPIRED',
  'CANCELLED',
] as const;

export type AssistedApplyState = (typeof ASSISTED_APPLY_STATES)[number];

export const PACKET_TTL_MS = 24 * 60 * 60_000;

const ALLOWED_TRANSITIONS: Record<AssistedApplyState, readonly AssistedApplyState[]> = {
  DRAFT: ['READY_FOR_REVIEW', 'BLOCKED', 'CANCELLED'],
  READY_FOR_REVIEW: ['APPROVED_FOR_MANUAL_SUBMISSION', 'EXPIRED', 'CANCELLED'],
  BLOCKED: ['READY_FOR_REVIEW', 'EXPIRED', 'CANCELLED'],
  APPROVED_FOR_MANUAL_SUBMISSION: ['EXPIRED', 'CANCELLED'],
  EXPIRED: [],
  CANCELLED: [],
};

export function canTransitionAssistedApply(from: AssistedApplyState, to: AssistedApplyState): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface AssistedApplyCareerItemInput {
  id: number;
  kind: string;
  status: string;
  evidenceLevel: string;
  role: string | null;
  employer: string | null;
  text: string;
}

export interface AssistedApplyClaimInput {
  id: number;
  type: string;
  canonicalText: string;
  verificationStatus: string;
  sensitivity: string;
  externalUseAllowed: boolean;
}

export interface AssistedApplyAnswerDraft {
  questionKey: string;
  prompt: string;
  draftText: string | null;
  sourceRefs: string[];
  requiresUserInput: boolean;
  sensitive: boolean;
}

export interface AssistedApplyReadinessChecklist {
  hasResumeDocument: boolean;
  hasConfirmedEvidence: boolean;
  missingFields: string[];
  blockers: string[];
}

export interface AssistedApplyPacketBuildResult {
  status: 'READY_FOR_REVIEW' | 'BLOCKED';
  fingerprint: string;
  readinessChecklist: AssistedApplyReadinessChecklist;
  answerDrafts: AssistedApplyAnswerDraft[];
  packetSnapshot: {
    jobId: number;
    title: string;
    companyName: string;
    applyUrl: string | null;
    resumeId: number | null;
    confirmedCareerItemIds: number[];
    verifiedClaimIds: number[];
    answerDrafts: AssistedApplyAnswerDraft[];
    dryRunOnly: true;
  };
}

export function filterConfirmedCareerItemsForApply(
  items: readonly AssistedApplyCareerItemInput[],
): AssistedApplyCareerItemInput[] {
  return items.filter(
    (i) =>
      i.status === 'confirmed' &&
      i.evidenceLevel === 'user_confirmed' &&
      i.kind !== 'gap' &&
      i.kind !== 'target_kpi' &&
      i.kind !== 'strategy_proposal',
  );
}

export function filterVerifiedClaimsForApply(
  claims: readonly AssistedApplyClaimInput[],
): AssistedApplyClaimInput[] {
  return claims.filter(
    (c) =>
      c.verificationStatus === 'verified' &&
      c.externalUseAllowed === true &&
      c.sensitivity === 'normal',
  );
}

function computeAssistedApplyFingerprint(input: {
  jobId: number;
  jobUpdatedAtIso: string;
  resumeId: number | null;
  confirmedCareerItemIds: readonly number[];
  verifiedClaimIds: readonly number[];
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        jobId: input.jobId,
        jobUpdatedAtIso: input.jobUpdatedAtIso,
        resumeId: input.resumeId,
        confirmedCareerItemIds: [...input.confirmedCareerItemIds].sort((a, b) => a - b),
        verifiedClaimIds: [...input.verifiedClaimIds].sort((a, b) => a - b),
      }),
    )
    .digest('hex');
}

export function buildAssistedApplyPacketPure(input: {
  jobId: number;
  title: string;
  companyName: string;
  applyUrl: string | null;
  jobUpdatedAt: Date;
  resumeId: number | null;
  careerItems: readonly AssistedApplyCareerItemInput[];
  claims: readonly AssistedApplyClaimInput[];
}): AssistedApplyPacketBuildResult {
  const confirmedItems = filterConfirmedCareerItemsForApply(input.careerItems);
  const verifiedClaims = filterVerifiedClaimsForApply(input.claims);

  const hasResumeDocument = input.resumeId !== null;
  const hasConfirmedEvidence = confirmedItems.length > 0 || verifiedClaims.length > 0;
  const missingFields: string[] = [];
  const blockers: string[] = [];

  if (!hasResumeDocument) {
    missingFields.push('resume_document');
    blockers.push('Attach or select a resume document before manual submission.');
  }
  if (!hasConfirmedEvidence) {
    missingFields.push('confirmed_evidence');
    blockers.push('At least one confirmed Career Master item or verified Claim is required.');
  }

  const answerDrafts: AssistedApplyAnswerDraft[] = [];

  if (confirmedItems.length > 0 || verifiedClaims.length > 0) {
    const primaryItem = confirmedItems[0];
    const primaryClaim = verifiedClaims[0];
    const refs: string[] = [];
    const snippets: string[] = [];
    if (primaryItem) {
      refs.push(`careerItem:${primaryItem.id}`);
      snippets.push(primaryItem.text.trim());
    }
    if (primaryClaim) {
      refs.push(`claim:${primaryClaim.id}`);
      if (!primaryItem) snippets.push(primaryClaim.canonicalText.trim());
    }
    answerDrafts.push({
      questionKey: 'relevant_experience',
      prompt: `Relevant confirmed experience for ${input.title}`,
      draftText: snippets.join(' '),
      sourceRefs: refs,
      requiresUserInput: false,
      sensitive: false,
    });
  } else {
    answerDrafts.push({
      questionKey: 'relevant_experience',
      prompt: `Relevant confirmed experience for ${input.title}`,
      draftText: null,
      sourceRefs: [],
      requiresUserInput: true,
      sensitive: false,
    });
  }

  // Sensitive fields always require explicit human input
  answerDrafts.push(
    {
      questionKey: 'work_authorization',
      prompt: 'Work authorization / visa sponsorship status',
      draftText: null,
      sourceRefs: [],
      requiresUserInput: true,
      sensitive: true,
    },
    {
      questionKey: 'compensation_expectations',
      prompt: 'Compensation expectations',
      draftText: null,
      sourceRefs: [],
      requiresUserInput: true,
      sensitive: true,
    },
  );

  const confirmedCareerItemIds = confirmedItems.map((i) => i.id);
  const verifiedClaimIds = verifiedClaims.map((c) => c.id);
  const fingerprint = computeAssistedApplyFingerprint({
    jobId: input.jobId,
    jobUpdatedAtIso: input.jobUpdatedAt.toISOString(),
    resumeId: input.resumeId,
    confirmedCareerItemIds,
    verifiedClaimIds,
  });

  return {
    status: blockers.length > 0 ? 'BLOCKED' : 'READY_FOR_REVIEW',
    fingerprint,
    readinessChecklist: {
      hasResumeDocument,
      hasConfirmedEvidence,
      missingFields,
      blockers,
    },
    answerDrafts,
    packetSnapshot: {
      jobId: input.jobId,
      title: input.title,
      companyName: input.companyName,
      applyUrl: input.applyUrl,
      resumeId: input.resumeId,
      confirmedCareerItemIds,
      verifiedClaimIds,
      answerDrafts,
      dryRunOnly: true,
    },
  };
}
