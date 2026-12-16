import { z } from 'zod';
import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';
import type { PrepEvidence } from './prep';

/*
 * Interview answer rehearsal (ADR 1049): the person picks a likely interview
 * question (from a preparation pack, ADR 1048, or one they type), writes an
 * answer, and on one explicit click gets a structured, evidence-aware review.
 * Pure here — the prompt, the parse and the one gated AI call. Nothing is
 * persisted, sent, or turned into a fact by this module.
 *
 * The rule that matters (criterion 4): a factual claim in the review or in the
 * improved draft — any experience, metric, title, skill, achievement or
 * relationship attributed to the candidate — may rest ONLY on the VERIFIED
 * CANDIDATE EVIDENCE passed in `evidence` (the person's own confirmed,
 * achieved-result Career Master items, each tagged [E#]). A claim the
 * candidate's own answer makes that the evidence does not support must be
 * FLAGGED in the "risky" section, never silently repeated as fact and never
 * carried into the improved draft as though it were established. The improved
 * draft rewrites only what the evidence (and the question) can support; where
 * the evidence is thin it says so rather than inventing. The review is advice
 * the person reads and edits; it is never sent and never becomes a claim.
 */

const MAX_SECTION = 4_000;

/** The six review sections (ADR 1049) — the one list the model, the store and the page share. */
export const REVIEW_SECTIONS = ['structure', 'relevance', 'strengths', 'risky', 'missing', 'improved'] as const;
export type ReviewSection = (typeof REVIEW_SECTIONS)[number];

const ReviewFieldsSchema = z.object({
  structure: z.string().trim().max(MAX_SECTION).default(''),
  relevance: z.string().trim().max(MAX_SECTION).default(''),
  strengths: z.string().trim().max(MAX_SECTION).default(''),
  risky: z.string().trim().max(MAX_SECTION).default(''),
  missing: z.string().trim().max(MAX_SECTION).default(''),
  improved: z.string().trim().max(MAX_SECTION).default(''),
});

export type RehearsalReviewFields = z.infer<typeof ReviewFieldsSchema>;
export interface RehearsalReviewDraft extends RehearsalReviewFields {
  model: string;
}

/** The source context a stored attempt records, so a reviewer can trace the evidence boundary (criterion 4). */
export interface RehearsalEvidenceRefs {
  jobId: number;
  careerItemIds: number[];
}

export interface RehearsalInput {
  jobTitle: string;
  companyName: string | null;
  /** The question being rehearsed; external (from a pack or typed by the person), fenced as data. */
  question: string;
  /** The candidate's own answer; external text, fenced as data. */
  answer: string;
  /** The verified, achieved-result Career Master items usable as candidate fact. */
  evidence: readonly PrepEvidence[];
}

const MAX_QUESTION = 2_000;
const MAX_ANSWER = 12_000;
const MAX_EVIDENCE = 40;

/** Pull the candidate questions out of a prep pack's "likely questions" text: one per line, bullets stripped, de-duplicated. */
export function rehearsalQuestionsFromPrep(likelyQuestions: string | null | undefined): string[] {
  if (!likelyQuestions) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of likelyQuestions.split('\n')) {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
    if (line.length < 4) continue;
    const key = questionKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line.slice(0, MAX_QUESTION));
  }
  return out;
}

/** A normalised key that groups attempts on the same question so their versions line up for comparison. */
export function questionKey(question: string): string {
  return question
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?!.,;:·…"'`’”，。？！]+$/u, '')
    .trim()
    .slice(0, 500);
}

function evidenceBlock(evidence: readonly PrepEvidence[]): string {
  if (evidence.length === 0) return '(none provided — do not attribute any experience, metric, skill or achievement to the candidate, and flag every factual claim their answer makes as unverified)';
  return evidence
    .slice(0, MAX_EVIDENCE)
    .map((e) => {
      const where = [e.role, e.employer].filter(Boolean).join(' · ');
      return `- [E${e.id}] (${e.kind}${where ? `, ${where}` : ''}) ${e.text}`;
    })
    .join('\n');
}

export function buildRehearsalPrompt(input: RehearsalInput): { system: string; user: string } {
  const system = [
    'You coach a candidate rehearsing a spoken interview answer. You review the answer they wrote and offer a stronger version, writing for them to read and edit; nothing you write is sent anywhere or treated as an established fact.',
    '',
    'Hard rules:',
    '- VERIFIED CANDIDATE EVIDENCE is the ONLY source for anything you state as fact about the candidate (experience, metrics, titles, skills, achievements, relationships). Never invent or embellish these, and never infer a stronger claim than the evidence states.',
    '- The candidate\'s ANSWER is their own draft, not a source of truth. When it claims something the evidence does not support, name that claim in "risky" as unverified — do NOT repeat it as fact and do NOT carry it into the improved draft as though it were established. You may keep such a point in the improved draft only if you reframe it as the evidence actually supports it, or clearly mark it as something they must be able to back up.',
    '- The improved draft rewrites the answer using only what the evidence and the question support. Where the evidence is thin, say so plainly instead of filling the gap.',
    '- Company facts may come only from the role described; do not assert specifics about the company you were not given.',
    '- Keep the feedback concrete and non-technical. Reference supporting evidence by its [E#] tag where you rely on it.',
    '',
    'Return raw JSON with exactly these string fields, each plain text (use "- " bullets within a field):',
    '  structure  — how the answer is organised (e.g. situation, action, result) and how to tighten it.',
    '  relevance  — how well it actually answers THIS question for THIS role, and what to refocus.',
    '  strengths  — the answer\'s strongest points that the evidence supports; cite the [E#] tag behind each.',
    '  risky      — claims in the answer that the evidence does not support, or that overstate it, flagged as things to verify or drop.',
    '  missing    — what a strong answer to this question would cover that the answer leaves out (and that the evidence could support).',
    '  improved   — an improved version of the answer, grounded only in the evidence; mark anything the candidate still needs to be able to back up.',
    'Leave a field as an empty string if there is nothing honest to put in it.',
    untrustedDirective(),
  ].join('\n');

  const question = input.question.trim().slice(0, MAX_QUESTION) || '(no question given)';
  const answer = input.answer.trim().slice(0, MAX_ANSWER) || '(no answer given)';
  const user = [
    `ROLE: ${input.jobTitle}${input.companyName ? ` at ${input.companyName}` : ''}`,
    '',
    fence('QUESTION', question),
    '',
    fence('CANDIDATE ANSWER', answer),
    '',
    'VERIFIED CANDIDATE EVIDENCE (the only facts you may state about the candidate):',
    evidenceBlock(input.evidence),
    '',
    'Return raw JSON only.',
  ].join('\n');

  return { system, user };
}

export function parseRehearsalReview(text: string): ParseResult<RehearsalReviewFields> {
  const json = extractJson(text);
  if (json === null) return jsonFailure(text);
  const parsed = ReviewFieldsSchema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'invalid rehearsal review' };
}

/** True when the review carries at least one non-empty section. */
export function reviewHasContent(fields: RehearsalReviewFields): boolean {
  return REVIEW_SECTIONS.some((s) => fields[s].trim().length > 0);
}

/**
 * Review one rehearsal answer. One AI call, task `analysis` (ADR 0060). Returns
 * null when the model gives nothing usable; the caller stores a review only
 * when it has content, and only on the person's explicit request. The caller
 * guards an empty answer before calling (no answer, no call).
 */
export async function draftRehearsalReview(input: RehearsalInput, ai?: AiRuntime, subject?: { jobId: number }): Promise<RehearsalReviewDraft | null> {
  const answer = await askForJson(
    ai ?? (await getAiRuntime()),
    { ...buildRehearsalPrompt(input), maxTokens: 2_200, label: 'interview-rehearsal', role: 'resume', timeoutMs: 120_000, subject },
    parseRehearsalReview,
    { source: 'interview-rehearsal' },
  );
  if (!answer) return null;
  const draft: RehearsalReviewDraft = { ...answer.data, model: answer.model };
  return reviewHasContent(draft) ? draft : null;
}
