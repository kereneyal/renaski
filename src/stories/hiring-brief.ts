import { z } from 'zod';
import { askForJson } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { readJsonReply } from '../json-reply';
import type { ParseResult } from '../text-utils';
import type { StoryEvidence } from './model';
import { unbackedIn } from './numbers';
import { proseInLanguage, type PackLanguage } from './pack';

/*
 * The Hiring Intelligence Brief (ADR 1059): the recruiter's perspective on
 * ONE job, read from its posting in one gated call (label `hiring-brief`,
 * task `analysis`), and held to what it was given by code:
 *
 * - Every point carries a label. `explicit` means the posting says it, and
 *   it stands only on a quote the posting carries word for word; a point
 *   that claims `explicit` without one is read as a `strong_inference`.
 *   Nothing the model writes about the company is a fact: the page says so.
 * - The hiring committee is a simulation of FUNCTIONS (HR, the hiring
 *   manager, engineering…), never a claim about a person.
 * - A strength stands only on the person's verified evidence — confirmed,
 *   achieved Career Master items and verified claims, tagged [E#] / [C#] —
 *   that the call was shown: a strength citing nothing it was given is
 *   dropped, and so is one stating a number its evidence does not.
 * - Nothing is sent, nothing becomes a claim or a Career Master item.
 */

const BRIEF_LABELS = ['explicit', 'strong_inference', 'hypothesis'] as const;
export type BriefLabel = (typeof BRIEF_LABELS)[number];

export interface BriefPoint {
  text: string;
  label: BriefLabel;
  /** The posting's own words behind an `explicit` point. */
  quote: string | null;
}

export interface HiringBrief {
  hiringNeed: BriefPoint[];
  committee: { role: string; focus: BriefPoint[] }[];
  hiddenExpectations: BriefPoint[];
  scorecard: { priorities: BriefPoint[]; dealBreakers: BriefPoint[]; successCriteria: BriefPoint[] };
  positioning: {
    strengths: { requirement: string; text: string; evidence: { source: 'career' | 'claim'; id: number }[] }[];
    gaps: { requirement: string; text: string }[];
  };
  questions: { likely: string[]; toAsk: string[] };
}

export interface HiringBriefInput {
  jobTitle: string;
  companyName: string | null;
  language: PackLanguage;
  /** The posting's text: external, fenced. */
  posting: string;
  /** The person's verified evidence: their own records. */
  evidence: readonly StoryEvidence[];
}

const LANGUAGE_NAME: Record<PackLanguage, string> = { en: 'English', he: 'Hebrew', es: 'Spanish', fr: 'French', uk: 'Ukrainian' };
const MAX_LINE = 400;
const MAX_LIST = 6;
const MAX_COMMITTEE = 5;
const MAX_POSTING = 10_000;
const MAX_EVIDENCE = 60;
/** A quote shorter than this proves nothing. */
const MIN_QUOTE = 4;
/** Words that read beyond a quote: a point using them is an inference, whatever it was labelled. */
const READING = /\b(impl(?:y|ies|ied)|suggests?|likely|probably|presumably|which means|indicat(?:es|ing))\b|(?:^|[\s(])(?:מרמז|מרמזת|מרמזים|מעיד|מעידה|כנראה|ככל הנראה|כלומר|נראה ש|ייתכן)/iu;

const text = z.preprocess((v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''), z.string().transform((s) => s.trim().slice(0, MAX_LINE)));
const objects = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x !== null && typeof x === 'object') : []);
const strings = z.preprocess(
  (v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []),
  z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, MAX_LINE)).filter(Boolean).slice(0, MAX_LIST)),
);
const label = z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''), z.string()).transform((v): BriefLabel => ((BRIEF_LABELS as readonly string[]).includes(v) ? (v as BriefLabel) : 'hypothesis'));
const point = z.object({ text, label, quote: text.optional() });
const points = z.preprocess(objects, z.array(point));
const obj = (v: unknown) => (v !== null && typeof v === 'object' ? v : {});

const ReplySchema = z.object({
  hiringNeed: points,
  committee: z.preprocess(objects, z.array(z.object({ role: text, focus: points }))),
  hiddenExpectations: points,
  scorecard: z.preprocess(obj, z.object({ priorities: points, dealBreakers: points, successCriteria: points })),
  positioning: z.preprocess(
    obj,
    z.object({
      strengths: z.preprocess(objects, z.array(z.object({ requirement: text, text, evidence: strings }))),
      gaps: z.preprocess(objects, z.array(z.object({ requirement: text, text }))),
    }),
  ),
  questions: z.preprocess(obj, z.object({ likely: strings, toAsk: strings })),
});
export type HiringBriefReply = z.infer<typeof ReplySchema>;

/** The evidence a brief is shown: the first `MAX_EVIDENCE` items. */
export const evidenceShown = (evidence: readonly StoryEvidence[]): StoryEvidence[] => evidence.slice(0, MAX_EVIDENCE);

/** The evidence as the model reads it: [E#] a Career Master item, [C#] a verified claim. */
export function evidenceBlock(evidence: readonly StoryEvidence[]): string {
  if (evidence.length === 0) return '(none)';
  return evidenceShown(evidence)
    .map((e) => `[${e.source === 'career' ? 'E' : 'C'}${e.id}] ${e.text}`)
    .join('\n');
}

export function buildHiringBriefPrompt(input: HiringBriefInput): { system: string; user: string } {
  const lang = LANGUAGE_NAME[input.language];
  const system = [
    `OUTPUT LANGUAGE: ${lang}. Write every value a person reads in natural ${lang}. Keep JSON keys, label values and evidence ids in English; copy a "quote" exactly as the posting writes it, in the posting's own language.`,
    ...(input.language === 'he' ? ['Inside a JSON string, write a Hebrew abbreviation mark as ״ (מנכ״ל, דו״ח), never a bare straight double quote.'] : []),
    '',
    "You read ONE job posting the way the people who will hire for it would, and prepare the candidate. You write for the candidate to review; nothing you write is sent or becomes a fact.",
    '',
    'Hard rules:',
    '- Label every point: "explicit" (the posting says it — give the exact words in "quote"), "strong_inference" (follows closely from what the posting says), or "hypothesis" (a reasonable guess). Never present a guess as a company fact; prefer the weaker label when unsure.',
    '- An "explicit" point only restates what its quote says. Any reading beyond the words ("this implies…", "which suggests…") is a separate "strong_inference" or "hypothesis" point.',
    '- The hiring committee is a simulation of FUNCTIONS (for example HR, Hiring Manager, Engineering, Product, a peer). Never invent a person, a name or a detail about anyone.',
    '- CANDIDATE EVIDENCE is the ONLY source of anything about the candidate. Every strength cites the evidence ids it rests on ([E#] or [C#], as given). Never invent experience, a number, a title or a result; what the evidence does not cover is a gap.',
    '- Company statements come only from the JOB POSTING. Be concise: one sentence a point, at most six points a list.',
    '',
    'Return raw JSON with exactly these fields (a point is { text, label, quote }):',
    '  hiringNeed: [point] — the business problem behind the role',
    '  committee: [{ role, focus: [point] }] — what each function on the panel likely weighs',
    '  hiddenExpectations: [point] — what matters beyond the listed requirements',
    '  scorecard: { priorities: [point], dealBreakers: [point], successCriteria: [point] }',
    '  positioning: { strengths: [{ requirement, text, evidence: ["E12", "C3"] }], gaps: [{ requirement, text }] }',
    '  questions: { likely: [string], toAsk: [string] } — likely interview questions, and smart questions for the candidate to ask',
    'Use empty arrays where there is nothing honest to say.',
    untrustedDirective(),
  ].join('\n');
  const user = [
    `ROLE: ${input.jobTitle}${input.companyName ? ` at ${input.companyName}` : ''}`,
    '',
    fence('JOB POSTING', input.posting.trim().slice(0, MAX_POSTING) || '(no posting text on file)'),
    '',
    'CANDIDATE EVIDENCE (verified; the only facts about the candidate):',
    evidenceBlock(input.evidence),
    '',
    `Return raw JSON only, every value a person reads in ${lang}.`,
  ].join('\n');
  return { system, user };
}

/** The text a person reads, for the language check: never a quote, which stays in the posting's language. */
function proseOf(r: HiringBriefReply): string[] {
  const pts = (l: HiringBriefReply['hiringNeed']) => l.map((p) => p.text);
  return [
    ...pts(r.hiringNeed),
    ...r.committee.flatMap((c) => pts(c.focus)),
    ...pts(r.hiddenExpectations),
    ...pts(r.scorecard.priorities),
    ...pts(r.scorecard.dealBreakers),
    ...pts(r.scorecard.successCriteria),
    ...r.positioning.strengths.map((s) => s.text),
    ...r.positioning.gaps.map((g) => g.text),
    ...r.questions.likely,
    ...r.questions.toAsk,
  ];
}

export function parseHiringBrief(raw: string, language: PackLanguage = 'en'): ParseResult<HiringBriefReply> {
  // A Hebrew reply writes abbreviations with a straight quote (מנכ"ל): read it as #113 reads a story pack.
  const json = readJsonReply(raw);
  if (!json.ok) return json;
  const parsed = ReplySchema.safeParse(json.value);
  if (!parsed.success) return { ok: false, error: 'invalid hiring brief' };
  // A brief asked for in Hebrew and written in English is retried, as a story pack is (#113).
  if (!proseInLanguage(proseOf(parsed.data), language)) return { ok: false, error: `hiring brief not in ${LANGUAGE_NAME[language]}` };
  return { ok: true, data: parsed.data };
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** An `explicit` point stands only on a quote the posting carries; otherwise it is an inference. */
function groundPoint(p: { text: string; label: BriefLabel; quote?: string | undefined }, posting: string): BriefPoint | null {
  if (!p.text) return null;
  const quote = p.quote && p.quote.length >= MIN_QUOTE && squash(posting).includes(squash(p.quote)) ? p.quote : null;
  if (p.label === 'explicit' && (!quote || READING.test(p.text))) return { text: p.text, label: 'strong_inference', quote: null };
  return { text: p.text, label: p.label, quote: p.label === 'explicit' ? quote : null };
}

/** "E12", "[C3]", "e 12" → the evidence it names, when it was given. */
export function evidenceRef(ref: string, given: readonly StoryEvidence[]): { source: 'career' | 'claim'; id: number } | null {
  const m = /^\s*\[?\s*([EC])\s*(\d+)\s*\]?\s*$/i.exec(ref);
  if (!m) return null;
  const source = m[1]!.toUpperCase() === 'E' ? 'career' : 'claim';
  const id = Number(m[2]);
  return given.some((e) => e.source === source && e.id === id) ? { source, id } : null;
}

/** Hold the reply to the posting and the evidence it was given. */
export function groundHiringBrief(reply: HiringBriefReply, input: HiringBriefInput): HiringBrief {
  const shown = evidenceShown(input.evidence);
  const pts = (list: HiringBriefReply['hiringNeed']) => list.map((p) => groundPoint(p, input.posting)).filter((p): p is BriefPoint => p !== null).slice(0, MAX_LIST);
  const strengths = reply.positioning.strengths
    .map((s) => {
      const evidence = [...new Map(s.evidence.map((r) => evidenceRef(r, shown)).filter((r) => r !== null).map((r) => [`${r.source}:${r.id}`, r])).values()];
      const support = shown.filter((e) => evidence.some((r) => r.source === e.source && r.id === e.id)).map((e) => e.text).join('\n');
      return { requirement: s.requirement, text: s.text, evidence, support };
    })
    // No evidence it was shown, or a number its evidence does not state: not a strength.
    .filter((s) => s.text && s.evidence.length > 0 && unbackedIn(s.text, s.support).length === 0)
    .slice(0, MAX_LIST)
    .map(({ support: _support, ...s }) => s);
  return {
    hiringNeed: pts(reply.hiringNeed),
    committee: reply.committee
      .filter((c) => c.role)
      .slice(0, MAX_COMMITTEE)
      .map((c) => ({ role: c.role, focus: pts(c.focus) }))
      .filter((c) => c.focus.length > 0),
    hiddenExpectations: pts(reply.hiddenExpectations),
    scorecard: { priorities: pts(reply.scorecard.priorities), dealBreakers: pts(reply.scorecard.dealBreakers), successCriteria: pts(reply.scorecard.successCriteria) },
    positioning: { strengths, gaps: reply.positioning.gaps.filter((g) => g.requirement || g.text).slice(0, MAX_LIST) },
    questions: reply.questions,
  };
}

function hasContent(b: HiringBrief): boolean {
  return b.hiringNeed.length + b.scorecard.priorities.length + b.positioning.strengths.length + b.positioning.gaps.length + b.questions.likely.length > 0;
}

const storedPoint = z.object({ text: z.string(), label: z.enum(BRIEF_LABELS), quote: z.string().nullable() });
const StoredSchema = z.object({
  hiringNeed: z.array(storedPoint),
  committee: z.array(z.object({ role: z.string(), focus: z.array(storedPoint) })),
  hiddenExpectations: z.array(storedPoint),
  scorecard: z.object({ priorities: z.array(storedPoint), dealBreakers: z.array(storedPoint), successCriteria: z.array(storedPoint) }),
  positioning: z.object({
    strengths: z.array(z.object({ requirement: z.string(), text: z.string(), evidence: z.array(z.object({ source: z.enum(['career', 'claim']), id: z.number().int() })) })),
    gaps: z.array(z.object({ requirement: z.string(), text: z.string() })),
  }),
  questions: z.object({ likely: z.array(z.string()), toAsk: z.array(z.string()) }),
});

const EMPTY_BRIEF: HiringBrief = { hiringNeed: [], committee: [], hiddenExpectations: [], scorecard: { priorities: [], dealBreakers: [], successCriteria: [] }, positioning: { strengths: [], gaps: [] }, questions: { likely: [], toAsk: [] } };

/** A stored brief, read back: one that does not read as a brief reads as empty, never throws. */
export function readHiringBrief(raw: unknown): HiringBrief {
  const parsed = StoredSchema.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_BRIEF;
}

/**
 * What the story pack is told of the brief: the hiring need and the
 * scorecard's priorities, each with its label, so "why it matters" ties a
 * story to the employer's need without promoting a hypothesis.
 */
export function briefForPack(b: HiringBrief): string[] {
  return [...b.hiringNeed.map((p) => `need (${p.label}): ${p.text}`), ...b.scorecard.priorities.map((p) => `priority (${p.label}): ${p.text}`), ...b.scorecard.dealBreakers.map((p) => `deal-breaker (${p.label}): ${p.text}`)].slice(0, 12);
}

/** The brief, in one gated AI call (task `analysis`). Null when the model gives nothing usable. */
export async function draftHiringBrief(input: HiringBriefInput, ai?: AiRuntime, subject?: { jobId: number }): Promise<{ brief: HiringBrief; model: string } | null> {
  const answer = await askForJson(
    ai ?? (await getAiRuntime()),
    { ...buildHiringBriefPrompt(input), maxTokens: input.language === 'en' ? 4_000 : 7_000, label: 'hiring-brief', role: 'resume', timeoutMs: 180_000, subject },
    (text) => parseHiringBrief(text, input.language),
    { source: 'hiring-brief' },
  );
  if (!answer) return null;
  const brief = groundHiringBrief(answer.data, input);
  return hasContent(brief) ? { brief, model: answer.model } : null;
}
