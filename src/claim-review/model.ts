import { createHash } from 'node:crypto';
import { z } from 'zod';
import { metricsIn } from '../claims/model';

/*
 * The independent claim review (ADR 1019, spec §7.7 "a separate AI review
 * for unsupported claims"). A second model, given the text and the verified
 * claims, says for each factual sentence what backs it. Pure: the anchor
 * below is what makes its reply trustworthy enough to show.
 *
 * The rules that matter:
 * - The review is advice. It never approves, blocks or edits anything; the
 *   deterministic fact gate (ADR 0020) stays the gate.
 * - A finding names a sentence that is in the text, word for word, or it is
 *   dropped. A claim id the reply cites must be a verified claim it was
 *   given; a "the resume says so" must quote the resume. Anything that fails
 *   falls to "nothing backs it", never the other way.
 * - A number in the sentence that its support does not state makes it
 *   "overstated" whatever the model said: the one check code can do itself.
 * - The review belongs to the exact text it read (`reviewedHash`): an edit
 *   makes it stale, and the page says so.
 */

export const CLAIM_REVIEW_PROMPT_VERSION = 1;

/** What backs one sentence: a verified claim, only the resume, nothing, or a claim it inflates. */
const REVIEW_VERDICTS = ['claim', 'resume', 'none', 'overstated'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

const MAX_FINDINGS = 40;
const MAX_SENTENCE = 600;
const MAX_WHY = 400;

export const ClaimReviewReplySchema = z.object({
  findings: z
    .array(
      z.object({
        sentence: z.string().max(MAX_SENTENCE * 2),
        verdict: z.enum(REVIEW_VERDICTS),
        claim_ids: z.array(z.number().int()).default([]),
        resume_quote: z.string().nullable().optional(),
        why: z.string().default(''),
      }),
    )
    .max(MAX_FINDINGS * 2),
});
export type ClaimReviewReply = z.infer<typeof ClaimReviewReplySchema>;

export interface ReviewFinding {
  sentence: string;
  verdict: ReviewVerdict;
  claimIds: number[];
  resumeQuote: string | null;
  why: string;
  /** The model said otherwise; code moved it (a missing quote, an unknown id, a number nothing states). */
  overruled: boolean;
}

/** A verified claim as the review reads it: its text and the wordings the person approved. */
export interface ReviewSource {
  id: number;
  texts: string[];
}

function squash(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function contains(haystack: string, needle: string): boolean {
  const n = squash(needle).toLowerCase();
  return n.length > 0 && squash(haystack).toLowerCase().includes(n);
}

/** Every number the sentence states that the support does not, by value and unit. */
export function unbackedNumbers(sentence: string, support: string): string[] {
  const have = new Set(metricsIn(support).map((m) => `${m.unit}:${m.value}`));
  return metricsIn(sentence)
    .filter((m) => !have.has(`${m.unit}:${m.value}`))
    .map((m) => m.text);
}

export interface AnchorResult {
  findings: ReviewFinding[];
  /** Sentences the reply named that are not in the text. */
  dropped: number;
}

/** The reply held to the text, the claims and the resume. */
export function anchorClaimReview(reply: ClaimReviewReply, input: { text: string; sources: readonly ReviewSource[]; resumeText: string }): AnchorResult {
  const byId = new Map(input.sources.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const findings: ReviewFinding[] = [];
  let dropped = 0;
  for (const f of reply.findings) {
    const sentence = squash(f.sentence).slice(0, MAX_SENTENCE);
    if (!contains(input.text, sentence)) {
      dropped += 1;
      continue;
    }
    const key = sentence.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const claimIds = [...new Set(f.claim_ids)].filter((id) => byId.has(id));
    const quote = f.resume_quote && contains(input.resumeText, f.resume_quote) ? squash(f.resume_quote).slice(0, MAX_SENTENCE) : null;
    let verdict: ReviewVerdict = f.verdict;
    if (verdict === 'claim' && claimIds.length === 0) verdict = quote ? 'resume' : 'none';
    if (verdict === 'resume' && !quote) verdict = claimIds.length > 0 ? 'claim' : 'none';
    if (verdict === 'claim' || verdict === 'resume') {
      const support = [...claimIds.flatMap((id) => byId.get(id)!.texts), quote ?? ''].join('\n');
      if (unbackedNumbers(sentence, support).length > 0) verdict = 'overstated';
    }
    findings.push({ sentence, verdict, claimIds, resumeQuote: quote, why: squash(f.why).slice(0, MAX_WHY), overruled: verdict !== f.verdict });
    if (findings.length >= MAX_FINDINGS) break;
  }
  return { findings, dropped };
}

export interface ReviewCounts {
  claim: number;
  resume: number;
  none: number;
  overstated: number;
}

export function reviewCounts(findings: readonly Pick<ReviewFinding, 'verdict'>[]): ReviewCounts {
  const out: ReviewCounts = { claim: 0, resume: 0, none: 0, overstated: 0 };
  for (const f of findings) out[f.verdict] += 1;
  return out;
}

/** Whether a sentence wants the person's eye: nothing backs it, or it says more than its support. */
export function needsLook(verdict: ReviewVerdict): boolean {
  return verdict === 'none' || verdict === 'overstated';
}

/** The text a review belongs to, as a key: whitespace does not make it another text. */
export function reviewedHash(text: string): string {
  return createHash('sha256').update(squash(text)).digest('hex');
}

const StoredFindingSchema = z.object({
  sentence: z.string(),
  verdict: z.enum(REVIEW_VERDICTS),
  claimIds: z.array(z.number().int()),
  resumeQuote: z.string().nullable(),
  why: z.string(),
  overruled: z.boolean(),
});

/** The stored column, read back; an older or damaged shape reads as no findings. */
export function readFindings(v: unknown): ReviewFinding[] {
  const r = z.array(StoredFindingSchema).safeParse(v);
  return r.success ? r.data : [];
}
