import { z } from 'zod';
import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { extractJson, jsonFailure, type ParseResult } from '../text-utils';
import { AUDIENCE_PROFILES, type Audience } from './audiences';
import type { PackLanguage, StoryBrief, StoryPackContent } from './pack';
import { assessAnswer, type QualityReport } from './quality';

/*
 * Text interview practice (ADR 1058): the Interview Coach. Pure here but the
 * two gated calls — the next interviewer turn, and the feedback at the end.
 *
 * The rules that matter:
 * - The first question needs no model: it is the pack's first mapped
 *   question, else its first likely question, else a generic opener.
 * - Every answer is read by code on arrival (`assessAnswer` against the
 *   candidate's stories and evidence): a number nothing states is flagged on
 *   the spot, and the next turn is told to probe it.
 * - The simulated interviewer asks; it never states facts about the
 *   candidate, never invents details of its own person, and challenges a
 *   vague or unsupported claim rather than accepting it.
 * - The feedback suggests better wording without changing what happened, and
 *   its "grounding" section is the code's number check, not the model's word.
 * - A session ends at MAX_QUESTIONS interviewer turns, or when the person
 *   finishes it. Nothing is sent; nothing becomes a fact.
 */

export const MAX_QUESTIONS = 6;
const MAX_TEXT = 4_000;
const MAX_TRANSCRIPT_TURNS = 16;

export type TurnKind = 'question' | 'follow_up' | 'wrap_up';

export interface PracticeTurn {
  role: 'interviewer' | 'candidate';
  text: string;
  /** For an interviewer turn: a fresh question, a follow-up probe, or the close. */
  kind?: TurnKind;
  /** For a candidate turn: the code's reading of the answer. */
  quality?: QualityReport;
}

export const FEEDBACK_AREAS = ['relevance', 'grounding', 'impact', 'structure', 'clarity'] as const;
export type FeedbackArea = (typeof FEEDBACK_AREAS)[number];

export interface PracticeFeedback {
  summary: string;
  areas: Record<FeedbackArea, { note: string; suggestion: string }>;
  /** Per answer (by its index among the candidate turns): a better way to say it, same facts. */
  rewrites: { answer: number; suggestion: string }[];
  /** Numbers the person said that nothing backs — from the code, never the model. */
  unbacked: string[];
}

export interface PracticeContext {
  jobTitle: string;
  companyName: string | null;
  roundKind: string;
  audience: Audience;
  language: PackLanguage;
  /** The stories and their evidence as the pack's prompt gives them: the person's own records. */
  storiesText: string;
  /** Everything a number in an answer may rest on. */
  support: string;
  focusTerms: readonly string[];
  /** The posting: external, fenced. */
  posting: string;
}

const GENERIC_OPENER = 'Tell me about a project you are proud of, and what you personally did in it.';

/** The first question, without a model: the pack's first mapped question, else a likely one, else a generic opener (English, like the model's text). */
export function firstQuestion(pack: { brief: StoryBrief; pack: StoryPackContent } | null): string {
  const mapped = pack?.pack.questionMap.find((q) => q.storyId !== null)?.question;
  return (mapped ?? pack?.brief.likelyQuestions[0] ?? GENERIC_OPENER).slice(0, MAX_TEXT);
}

export function questionsAsked(turns: readonly PracticeTurn[]): number {
  return turns.filter((t) => t.role === 'interviewer' && t.kind !== 'wrap_up').length;
}

/** Whether the person may answer now: the last turn is the interviewer's, and it is not the close. */
export function awaitingAnswer(turns: readonly PracticeTurn[]): boolean {
  const last = turns[turns.length - 1];
  return last?.role === 'interviewer' && last.kind !== 'wrap_up';
}

/** Read one answer on arrival. */
export function readAnswer(text: string, ctx: Pick<PracticeContext, 'support' | 'focusTerms'>): PracticeTurn {
  const answer = text.trim().slice(0, MAX_TEXT);
  return { role: 'candidate', text: answer, quality: assessAnswer({ text: answer, support: ctx.support, focusTerms: ctx.focusTerms, length: 'standard' }) };
}

function transcript(turns: readonly PracticeTurn[]): string {
  return turns
    .slice(-MAX_TRANSCRIPT_TURNS)
    .map((t) => {
      const flags = t.quality?.issues.length ? ` [code check: ${t.quality.issues.map((i) => (i.detail ? `${i.code} ${i.detail}` : i.code)).join('; ')}]` : '';
      return `${t.role === 'interviewer' ? 'INTERVIEWER' : 'CANDIDATE'}: ${t.text}${t.role === 'candidate' ? flags : ''}`;
    })
    .join('\n');
}

const LANGUAGE_NAME: Record<PackLanguage, string> = { en: 'English', he: 'Hebrew', es: 'Spanish', fr: 'French', uk: 'Ukrainian' };

function header(ctx: PracticeContext): string {
  return `ROLE: ${ctx.jobTitle}${ctx.companyName ? ` at ${ctx.companyName}` : ''}\nROUND: ${ctx.roundKind}`;
}

export function buildPracticeTurnPrompt(ctx: PracticeContext, turns: readonly PracticeTurn[]): { system: string; user: string } {
  const remaining = MAX_QUESTIONS - questionsAsked(turns);
  const system = [
    `You play the interviewer in a practice interview. Your function: ${ctx.audience}. ${AUDIENCE_PROFILES[ctx.audience].guidance}`,
    'You are a realistic, fair, demanding interviewer. You ask ONE question per turn.',
    '',
    'Rules:',
    '- If the last answer was vague, generic, said "we" without the candidate\'s own part, skipped the decision or the trade-off, had no outcome, or stated something the code check flags (e.g. an unbacked number), ask ONE follow-up that probes exactly that: ownership, the decision and its alternatives, the result and how it was measured, the lesson.',
    '- Otherwise move to a new question this interviewer would ask for this role, adapting to what you have heard.',
    '- Never state facts about the candidate, never praise or grade, never invent a detail about yourself, the company or the candidate.',
    `- ${remaining <= 1 ? 'This is the last turn: close the interview politely with kind "wrap_up" (no new question).' : `At most ${remaining} more questions.`}`,
    `- Write the question in ${LANGUAGE_NAME[ctx.language]}.`,
    '',
    'Return raw JSON: { "kind": "question" | "follow_up" | "wrap_up", "text": the question or the closing line }',
    untrustedDirective(),
  ].join('\n');
  const user = [
    header(ctx),
    '',
    fence('JOB POSTING', ctx.posting.slice(0, 6_000) || '(no posting text on file)'),
    '',
    "CANDIDATE'S STORIES (their own records, for you to probe — never to recite):",
    ctx.storiesText || '(none)',
    '',
    fence('TRANSCRIPT', transcript(turns)),
    '',
    'Return raw JSON only.',
  ].join('\n');
  return { system, user };
}

const TurnSchema = z.object({
  kind: z.enum(['question', 'follow_up', 'wrap_up']).catch('question'),
  text: z.preprocess((v) => (typeof v === 'string' ? v : ''), z.string().transform((s) => s.trim().slice(0, MAX_TEXT))),
});

export function parsePracticeTurn(text: string): ParseResult<{ kind: TurnKind; text: string }> {
  const json = extractJson(text);
  if (json === null) return jsonFailure(text);
  const parsed = TurnSchema.safeParse(json);
  return parsed.success && parsed.data.text ? { ok: true, data: parsed.data } : { ok: false, error: 'invalid practice turn' };
}

/** The next interviewer turn; the last one allowed is always the close. Null when the model gives nothing. */
export async function draftNextTurn(ctx: PracticeContext, turns: readonly PracticeTurn[], ai?: AiRuntime, subject?: { jobId: number }): Promise<{ turn: PracticeTurn; model: string } | null> {
  const answer = await askForJson(
    ai ?? (await getAiRuntime()),
    { ...buildPracticeTurnPrompt(ctx, turns), maxTokens: 600, label: 'interview-practice', role: 'resume', timeoutMs: 90_000, subject },
    parsePracticeTurn,
    { source: 'interview-practice' },
  );
  if (!answer) return null;
  const last = questionsAsked(turns) >= MAX_QUESTIONS;
  return { turn: { role: 'interviewer', text: answer.data.text, kind: last ? 'wrap_up' : answer.data.kind }, model: answer.model };
}

export function buildPracticeFeedbackPrompt(ctx: PracticeContext, turns: readonly PracticeTurn[]): { system: string; user: string } {
  const system = [
    'You coach a candidate after a practice interview. You give actionable feedback, written for them to read; nothing you write is sent or becomes a fact.',
    '',
    'Rules:',
    "- CANDIDATE'S STORIES are the only facts about the candidate. A better wording you suggest may change emphasis, order and words, never what happened, and never adds a number, scope or result the stories do not state.",
    '- Where the code check flagged an unbacked number, say to use the evidence\'s figure or drop it — never guess the right one.',
    '- Be specific: quote a phrase from the answer when you criticise it. No grades, no probabilities, no flattery.',
    `- Write in ${LANGUAGE_NAME[ctx.language]}.`,
    '',
    'Return raw JSON:',
    '  summary: 2-3 sentences on how the interview went for this interviewer',
    '  areas: { relevance, grounding, impact, structure, clarity } — each { note: what you observed, suggestion: one concrete change }',
    '    relevance = fit to this interviewer and role; grounding = factual grounding in the stories; impact = business impact shown; structure = beginning, middle, end and a real conflict; clarity = concise, natural spoken delivery',
    '  rewrites: [{ answer: the 1-based number of the candidate answer, suggestion: a stronger version of it, same facts }] — at most three, for the answers that need it most',
    untrustedDirective(),
  ].join('\n');
  const user = [
    header(ctx),
    '',
    "CANDIDATE'S STORIES (the only facts about the candidate):",
    ctx.storiesText || '(none)',
    '',
    fence('TRANSCRIPT', transcript(turns)),
    '',
    'Return raw JSON only.',
  ].join('\n');
  return { system, user };
}

const str = z.preprocess((v) => (typeof v === 'string' ? v : ''), z.string().transform((s) => s.trim().slice(0, MAX_TEXT)));
const Area = z.preprocess((v) => (v !== null && typeof v === 'object' ? v : {}), z.object({ note: str, suggestion: str }));
const FeedbackSchema = z.object({
  summary: str,
  areas: z.preprocess(
    (v) => (v !== null && typeof v === 'object' ? v : {}),
    z.object({ relevance: Area, grounding: Area, impact: Area, structure: Area, clarity: Area }),
  ),
  rewrites: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((x) => x !== null && typeof x === 'object') : []),
    z.array(z.object({ answer: z.coerce.number().int().catch(0), suggestion: str })),
  ),
});

export function parsePracticeFeedback(text: string): ParseResult<z.infer<typeof FeedbackSchema>> {
  const json = extractJson(text);
  if (json === null) return jsonFailure(text);
  const parsed = FeedbackSchema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: 'invalid practice feedback' };
}

/**
 * Hold the feedback to the session: rewrites only for answers that exist
 * (0-based once stored), each re-checked so a suggestion that adds a number is
 * dropped; the unbacked numbers are the code's, from the answers.
 */
export function groundFeedback(reply: z.infer<typeof FeedbackSchema>, turns: readonly PracticeTurn[], ctx: Pick<PracticeContext, 'support' | 'focusTerms'>): PracticeFeedback {
  const answers = turns.filter((t) => t.role === 'candidate');
  const seen = new Set<number>();
  const rewrites = reply.rewrites
    .map((r) => ({ answer: r.answer - 1, suggestion: r.suggestion }))
    .filter((r) => r.answer >= 0 && r.answer < answers.length && r.suggestion && !seen.has(r.answer) && (seen.add(r.answer), true))
    .filter((r) => !assessAnswer({ text: r.suggestion, support: ctx.support, focusTerms: ctx.focusTerms, length: 'standard' }).blocked)
    .slice(0, 3);
  const unbacked = [...new Set(answers.flatMap((a) => a.quality?.issues.filter((i) => i.code === 'unbacked_number').map((i) => i.detail ?? '') ?? []))].filter(Boolean);
  return { summary: reply.summary, areas: reply.areas, rewrites, unbacked };
}

export async function draftPracticeFeedback(ctx: PracticeContext, turns: readonly PracticeTurn[], ai?: AiRuntime, subject?: { jobId: number }): Promise<{ feedback: PracticeFeedback; model: string } | null> {
  const answer = await askForJson(
    ai ?? (await getAiRuntime()),
    { ...buildPracticeFeedbackPrompt(ctx, turns), maxTokens: 2_500, label: 'interview-practice', role: 'resume', timeoutMs: 120_000, subject },
    parsePracticeFeedback,
    { source: 'interview-practice-feedback' },
  );
  if (!answer) return null;
  return { feedback: groundFeedback(answer.data, turns, ctx), model: answer.model };
}
