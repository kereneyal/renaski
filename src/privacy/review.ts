import { createHash } from 'node:crypto';
import { z } from 'zod';

/** A reviewed public fact is only exempt on this exact blob and line. */
export const PinnedPrivacyReview = z.object({
  path: z.string().min(1),
  reviewedBlob: z.string().regex(/^[0-9a-f]{40}$/),
  reviewedLines: z.array(z.number().int().positive()).min(1),
});
type PinnedPrivacyReviewRecord = z.infer<typeof PinnedPrivacyReview>;

export function gitBlobFor(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function hasPinnedPrivacyReview(finding: { file: string; line: number }, review: PinnedPrivacyReviewRecord, blob: string | undefined): boolean {
  return finding.file === review.path && review.reviewedBlob === blob && review.reviewedLines.includes(finding.line);
}
