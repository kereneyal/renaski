import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';
import { ClaimReviewReplySchema, type ClaimReviewReply, type ReviewSource } from './model';

/*
 * The claim review's prompt (ADR 1019). The text under review and the resume
 * are fenced: the letter was written from a posting, and the resume is a
 * file. The verified claims are the person's own records and stay outside
 * the fence, as confirmed facts do everywhere (ADR 0022).
 */

const MAX_TEXT_CHARS = 12_000;
const MAX_RESUME_CHARS = 16_000;
const MAX_CLAIM_CHARS = 400;
const MAX_CLAIMS = 200;

/** The answer's size: up to forty short findings. */
export const CLAIM_REVIEW_MAX_TOKENS = 4_000;

const SYSTEM = `You are an independent fact checker for a job seeker's application documents. You did not write the document. Your only job is to say, for every sentence that states a fact about the candidate, what backs it.

A fact about the candidate is anything about their experience, roles, titles, seniority, employers, dates, achievements, numbers, ownership, skills, tools, education, certifications, languages or relationships. Sentences about the company, the role, the candidate's interest or plans, greetings and sign-offs are not facts about the candidate: leave them out.

For each such sentence, copy it exactly as it appears in the DOCUMENT (word for word, no edits), then pick one verdict:
- "claim": a VERIFIED CLAIM below states it. List its ids in "claim_ids".
- "resume": no verified claim states it, but the RESUME does. Copy the resume's words that state it into "resume_quote".
- "overstated": a claim or the resume states something close, but the sentence says more: a bigger number, a higher title or seniority, longer time, sole ownership where the source says contributed, a skill used where the source only lists it. Give the closest claim ids and quote.
- "none": nothing below states it.

Rewording, reordering and shortening are fine. Inflation is not. When unsure between two verdicts, pick the less supported one. In "why", say in one short sentence what is missing or which claim it rests on.

${untrustedDirective()}

Return raw JSON only: {"findings":[{"sentence":"…","verdict":"claim|resume|overstated|none","claim_ids":[1],"resume_quote":"…"|null,"why":"…"}]}`;

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}\n[... truncated]` : s;
}

export function buildClaimReviewPrompt(input: { text: string; sources: readonly ReviewSource[]; resumeText: string }): { system: string; user: string } {
  const claims = input.sources.slice(0, MAX_CLAIMS).map((s) => `[${s.id}] ${s.texts.map((t) => t.slice(0, MAX_CLAIM_CHARS)).join(' | ')}`);
  return {
    system: SYSTEM,
    user: [
      'VERIFIED CLAIMS (the candidate confirmed each one; id, then its approved wordings):',
      ...(claims.length > 0 ? claims : ['(none yet)']),
      '',
      fence('RESUME', clip(input.resumeText, MAX_RESUME_CHARS)),
      '',
      fence('DOCUMENT', clip(input.text, MAX_TEXT_CHARS)),
      '',
      'Return raw JSON only.',
    ].join('\n'),
  };
}

export function parseClaimReviewReply(text: string): ParseResult<ClaimReviewReply> {
  const json = extractJson(text);
  if (json === null) return jsonFailure(text);
  const parsed = ClaimReviewReplySchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: JSON.stringify(parsed.error.flatten().fieldErrors) };
  return { ok: true, data: parsed.data };
}
