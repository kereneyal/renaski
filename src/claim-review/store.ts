import type { ClaimReview } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import type { ReviewFinding } from './model';

/*
 * The claim reviews (ADR 1019): the only file that touches `claim_review`.
 */

/**
 * The claims a review reads: verified ones the person allows outside this
 * machine (claims/model.ts:usableExternally), each with its approved
 * wordings, oldest first. A letter that rests on a confidential claim is
 * flagged, which is the point.
 */
export async function reviewSources(): Promise<{ id: number; texts: string[] }[]> {
  const rows = await prisma.claim.findMany({ where: { verificationStatus: 'verified', sensitivity: 'normal', externalUseAllowed: true }, orderBy: { id: 'asc' }, select: { id: true, canonicalText: true, approvedVariants: true } });
  return rows.map((r) => ({ id: r.id, texts: [r.canonicalText, ...r.approvedVariants] }));
}

export async function saveLetterReview(input: {
  coverLetterId: number;
  reviewedHash: string;
  findings: ReviewFinding[];
  needsLook: number;
  dropped: number;
  claimsGiven: number;
  model: string;
  promptVersion: number;
}): Promise<ClaimReview> {
  const row = await prisma.claimReview.create({ data: { ...input, findings: input.findings as unknown as object } });
  await recordEvent({
    actor: 'ai',
    action: 'claims.reviewed',
    entityType: 'cover_letter',
    entityId: input.coverLetterId,
    details: { review: row.id, findings: input.findings.length, needsLook: input.needsLook, dropped: input.dropped },
    model: input.model,
    promptVersion: input.promptVersion,
  });
  return row;
}

/** The newest review of each letter, by letter id. */
export async function latestLetterReviews(letterIds: readonly number[]): Promise<Map<number, ClaimReview>> {
  if (letterIds.length === 0) return new Map();
  const rows = await prisma.claimReview.findMany({ where: { coverLetterId: { in: [...letterIds] } }, orderBy: { createdAt: 'desc' } });
  const out = new Map<number, ClaimReview>();
  for (const r of rows) if (r.coverLetterId !== null && !out.has(r.coverLetterId)) out.set(r.coverLetterId, r);
  return out;
}
