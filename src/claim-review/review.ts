import type { ClaimReview } from '../generated/prisma/client';
import { logger } from '../logger';
import { getAiRuntime } from '../ai-runtime';
import { askForJson } from '../ai-json';
import { RESUME_TIMEOUT_MS } from '../resume/prompts';
import { CLAIM_REVIEW_PROMPT_VERSION, anchorClaimReview, needsLook, reviewedHash } from './model';
import { buildClaimReviewPrompt, CLAIM_REVIEW_MAX_TOKENS, parseClaimReviewReply } from './prompts';
import { reviewSources, saveLetterReview } from './store';

/*
 * One claim review of one cover letter (ADR 1019). Runs on the analysis
 * task's engine, not the letter's, so by default a different model reads
 * what the first one wrote. Null when the engine gave no usable answer.
 */
export async function reviewLetterClaims(letter: { id: number; jobId: number; text: string; resumeText: string }, onError?: (reason: string) => void): Promise<ClaimReview | null> {
  const sources = await reviewSources();
  const input = { text: letter.text, sources, resumeText: letter.resumeText };
  const answer = await askForJson(
    await getAiRuntime(),
    { ...buildClaimReviewPrompt(input), maxTokens: CLAIM_REVIEW_MAX_TOKENS, label: 'claim-review', role: 'resume', timeoutMs: RESUME_TIMEOUT_MS.review, onError, subject: { jobId: letter.jobId } },
    parseClaimReviewReply,
    { coverLetterId: letter.id },
  );
  if (!answer) return null;
  const anchored = anchorClaimReview(answer.data, input);
  const flagged = anchored.findings.filter((f) => needsLook(f.verdict)).length;
  const row = await saveLetterReview({
    coverLetterId: letter.id,
    reviewedHash: reviewedHash(letter.text),
    findings: anchored.findings,
    needsLook: flagged,
    dropped: anchored.dropped,
    claimsGiven: sources.length,
    model: answer.model,
    promptVersion: CLAIM_REVIEW_PROMPT_VERSION,
  });
  logger.info(
    { reviewId: row.id, coverLetterId: letter.id, findings: anchored.findings.length, needsLook: flagged, dropped: anchored.dropped, overruled: anchored.findings.filter((f) => f.overruled).length, claims: sources.length, ms: answer.ms },
    'claims: reviewed',
  );
  return row;
}
