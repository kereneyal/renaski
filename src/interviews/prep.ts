import { z } from 'zod';
import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';

/*
 * The interview preparation pack (ADR 1048): an evidence-backed, editable
 * draft the person generates on explicit click from a round. Pure here — the
 * prompt, the parse and the one gated AI call. Nothing is persisted, sent, or
 * turned into a fact by this module.
 *
 * The rule that matters: a candidate-specific claim (a fit point, a suggested
 * story) may rest ONLY on the verified evidence passed in `evidence` — the
 * person's own confirmed, achieved-result Career Master items. Company
 * knowledge may rest ONLY on the research findings passed in `research`.
 * Likely questions and questions to ask the interviewer are generated
 * suggestions, never facts about the candidate, and are kept in their own
 * sections so the reader can tell them apart. The draft invents nothing: no
 * experience, metric, title, skill, relationship or company fact that is not
 * in the evidence. It is advice to the person, reviewed and edited before use;
 * it never becomes a verified claim and is never sent.
 */

const MAX_SECTION = 4_000;

export const PrepFieldsSchema = z.object({
  roleSummary: z.string().trim().max(MAX_SECTION).default(''),
  fitPoints: z.string().trim().max(MAX_SECTION).default(''),
  likelyQuestions: z.string().trim().max(MAX_SECTION).default(''),
  suggestedStories: z.string().trim().max(MAX_SECTION).default(''),
  gapsRisks: z.string().trim().max(MAX_SECTION).default(''),
  questionsToAsk: z.string().trim().max(MAX_SECTION).default(''),
});

export type InterviewPrepFields = z.infer<typeof PrepFieldsSchema>;
export interface InterviewPrepDraft extends InterviewPrepFields {
  model: string;
}

/** The ordered sections a prep pack holds — the one list the model, the store and the page share. */
export const PREP_SECTIONS = ['roleSummary', 'fitPoints', 'likelyQuestions', 'suggestedStories', 'gapsRisks', 'questionsToAsk'] as const;
export type PrepSection = (typeof PREP_SECTIONS)[number];

/** One verified candidate evidence item the draft may attribute to the person. */
export interface PrepEvidence {
  id: number;
  kind: string;
  text: string;
  employer: string | null;
  role: string | null;
}

/** One current company research finding; external text, fenced as data. */
export interface PrepResearch {
  id: number;
  subject: string;
  statement: string;
}

/** The source context a generated pack records, so a reviewer can trace it (ADR 1048, criterion 4). */
export interface PrepEvidenceRefs {
  jobId: number;
  careerItemIds: number[];
  researchIds: number[];
}

export interface PrepInput {
  jobTitle: string;
  companyName: string | null;
  /** The posting's own text; external, fenced as data. May be empty. */
  posting: string;
  research: readonly PrepResearch[];
  /** The verified, achieved-result Career Master items usable as candidate fact. */
  evidence: readonly PrepEvidence[];
}

const MAX_POSTING = 12_000;
const MAX_EVIDENCE = 40;
const MAX_RESEARCH = 40;

function evidenceBlock(evidence: readonly PrepEvidence[]): string {
  if (evidence.length === 0) return '(none provided — do not attribute any experience, metric, skill or achievement to the candidate)';
  return evidence
    .slice(0, MAX_EVIDENCE)
    .map((e) => {
      const where = [e.role, e.employer].filter(Boolean).join(' · ');
      return `- [E${e.id}] (${e.kind}${where ? `, ${where}` : ''}) ${e.text}`;
    })
    .join('\n');
}

function researchText(research: readonly PrepResearch[]): string {
  if (research.length === 0) return '(no research on file — do not state any company fact that is not general knowledge from the posting)';
  return research
    .slice(0, MAX_RESEARCH)
    .map((r) => `- (${r.subject}) ${r.statement}`)
    .join('\n');
}

export function buildInterviewPrepPrompt(input: PrepInput): { system: string; user: string } {
  const system = [
    'You prepare a candidate for a job interview by drafting a factual preparation pack.',
    'You write for the candidate to review and edit; nothing you write is sent anywhere or treated as an established fact.',
    '',
    'Hard rules:',
    '- VERIFIED CANDIDATE EVIDENCE is the ONLY source for anything you attribute to the candidate (experience, metrics, titles, skills, achievements, relationships). Never invent or embellish these, and never infer a stronger claim than the evidence states. If the evidence is thin, say so plainly.',
    '- COMPANY RESEARCH and the JOB POSTING are the ONLY sources for statements about the company. Do not assert company facts that are not there.',
    '- "Likely interview questions" and "Questions to ask the interviewer" are generated suggestions to help the candidate prepare. They are NOT claims about the candidate. Phrase them as questions.',
    '- "Suggested experience stories" must each be grounded in a specific evidence item; reference it by its [E#] tag. Do not propose a story the evidence cannot support.',
    '- "Known gaps or risks" names what the posting asks for that the evidence does not clearly cover — a prompt to prepare, never a fabricated strength.',
    '',
    'Return raw JSON with exactly these string fields, each plain text (use "- " bullets within a field):',
    '  roleSummary        — 2-4 sentences on the role and the company, from the posting and research only.',
    '  fitPoints          — the candidate\'s strongest, evidence-backed reasons to fit this role; each cites its [E#] tag.',
    '  likelyQuestions    — questions this interview is likely to ask, given the role.',
    '  suggestedStories   — experience stories the candidate could tell, each grounded in an [E#] evidence item.',
    '  gapsRisks          — gaps or risks between the posting and the evidence, to prepare for.',
    '  questionsToAsk     — thoughtful questions the candidate could ask the interviewer.',
    'Leave a field as an empty string if there is nothing honest to put in it.',
    untrustedDirective(),
  ].join('\n');

  const posting = input.posting.trim().slice(0, MAX_POSTING) || '(no posting text on file)';
  const user = [
    `ROLE: ${input.jobTitle}${input.companyName ? ` at ${input.companyName}` : ''}`,
    '',
    fence('JOB POSTING', posting),
    '',
    fence('COMPANY RESEARCH', researchText(input.research)),
    '',
    'VERIFIED CANDIDATE EVIDENCE (the only facts you may attribute to the candidate):',
    evidenceBlock(input.evidence),
    '',
    'Return raw JSON only.',
  ].join('\n');

  return { system, user };
}

export function parseInterviewPrep(text: string): ParseResult<InterviewPrepFields> {
  const json = extractJson(text);
  if (json === null) return jsonFailure(text);
  const parsed = PrepFieldsSchema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'invalid interview prep draft' };
}

/** True when the draft carries at least one non-empty section. */
export function prepHasContent(fields: InterviewPrepFields): boolean {
  return PREP_SECTIONS.some((s) => fields[s].trim().length > 0);
}

/**
 * Generate the preparation draft. One AI call, task `analysis` (ADR 0060).
 * Returns null when the model gives nothing usable; the caller persists only a
 * draft with content, and only on the person's explicit request.
 */
export async function draftInterviewPrep(input: PrepInput, ai?: AiRuntime, subject?: { jobId: number }): Promise<InterviewPrepDraft | null> {
  const answer = await askForJson(
    ai ?? (await getAiRuntime()),
    { ...buildInterviewPrepPrompt(input), maxTokens: 2_200, label: 'interview-prep', role: 'resume', timeoutMs: 120_000, subject },
    parseInterviewPrep,
    { source: 'interview-prep' },
  );
  if (!answer) return null;
  const draft: InterviewPrepDraft = { ...answer.data, model: answer.model };
  return prepHasContent(draft) ? draft : null;
}
