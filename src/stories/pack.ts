import { z } from 'zod';
import { askForJson, type JsonCallFailure } from '../ai-json';
import { getAiRuntime, type AiRuntime } from '../ai-runtime';
import { fence, untrustedDirective } from '../prompt-fence';
import { readJsonReply } from '../json-reply';
import type { ParseResult } from '../text-utils';
import { AUDIENCE_PROFILES, FRAMEWORKS, type Audience, type Framework } from './audiences';
import { COMPETENCIES, cleanCompetencies, competencyCues, type Competency } from './competencies';
import { linkedEvidence, storyText, type StoryEvidence, type StoryLike } from './model';
import { unbackedIn } from './numbers';
import { ANSWER_LENGTHS, assessAnswer, INTRO_WORDS, wordRange, type AnswerLength, type QualityReport } from './quality';

/*
 * The personalized interview story pack (ADR 1057): the Interview Analyzer
 * and the Narrative Composer in ONE call, the Story Matcher (match.ts) before
 * it and the Quality Evaluator (quality.ts) after it, both in code.
 *
 * The rules that matter:
 * - The model sees only the candidate stories the matcher chose, each with
 *   its linked evidence, and may tell only those. A story id it returns that
 *   it was not given is dropped; a question mapped to one becomes unmapped.
 * - Every variant is held to its own story and evidence by `assessAnswer`: a
 *   number neither states blocks it. The introduction is held to all of the
 *   stories and evidence it was given.
 * - What the interviewer weighs is a hypothesis about a FUNCTION (audiences.ts),
 *   never a fact about a person; the prompt says so and invents no detail
 *   about the interviewer.
 * - Variants change emphasis and framing, never the facts, and never write
 *   back to the canonical story.
 */

export const PACK_LANGUAGES = ['en', 'he', 'es', 'fr', 'uk'] as const;
export type PackLanguage = (typeof PACK_LANGUAGES)[number];
const LANGUAGE_NAME: Record<PackLanguage, string> = { en: 'English', he: 'Hebrew', es: 'Spanish', fr: 'French', uk: 'Ukrainian' };

/*
 * The answer budget. A pack is three stories told three ways (about 60–80,
 * 150–220 and 300–420 words), an introduction and the lists: some 2 700
 * words. In English that fits 6 000 tokens; Hebrew and Ukrainian take two to
 * three times the tokens per word, so a fixed 6 000 cut the Hebrew pack off
 * on any engine that applies the budget. The budget follows the language
 * instead of the pack shrinking: no length is dropped to fit.
 */
const ENGLISH_PACK_TOKENS = 6_000;
const PACK_TOKEN_FACTOR: Record<PackLanguage, number> = { en: 1, es: 1.3, fr: 1.3, uk: 1.8, he: 2 };
const PACK_TIMEOUT_MS = 180_000;
const MAX_TIMEOUT_FACTOR = 1.6;

/** The answer tokens and the clock a pack in this language is given. */
export function packBudget(language: PackLanguage): { maxTokens: number; timeoutMs: number } {
  const factor = PACK_TOKEN_FACTOR[language];
  return { maxTokens: Math.round(ENGLISH_PACK_TOKENS * factor), timeoutMs: Math.round(PACK_TIMEOUT_MS * Math.min(factor, MAX_TIMEOUT_FACTOR)) };
}

/** Languages whose script code can recognise, and the letters of that script. */
const SCRIPT: Partial<Record<PackLanguage, RegExp>> = { he: /[\u0590-\u05FF]/u, uk: /[\u0400-\u04FF]/u };
/** A text this short (in letters) says nothing about its language. */
const MIN_LETTERS = 20;
/** Share of a text's letters in the script for it to count as written in it: technical terms stay Latin. */
const SCRIPT_SHARE = 0.5;

export const DELIVERIES = ['spoken', 'written'] as const;
export type Delivery = (typeof DELIVERIES)[number];

const MAX_LINE = 600;
const MAX_ANSWER = 4_000;
const MAX_LIST = 10;
const PACK_STORIES = 3;
/** Candidates the matcher hands the model: enough to choose from, few enough to read. */
export const PACK_CANDIDATES = 6;

/** A model's text field: a string, cut to size; anything else reads as empty. */
const textOf = (max: number) => z.preprocess((v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''), z.string().transform((s) => s.trim().slice(0, max)));
const line = textOf(MAX_LINE);
const answer = textOf(MAX_ANSWER);
/** A list of lines: strings kept, anything else dropped, empties out, cut to size. */
const list = z.preprocess(
  (v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []),
  z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, MAX_LINE)).filter(Boolean).slice(0, MAX_LIST)),
);
/** The id the prompt wrote as [S12]: 12, "12" or "S12" all read as 12; anything else is no story. */
export function storyIdOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) && v > 0 ? v : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*\[?S?(\d+)\]?\s*$/i.exec(v);
  return m ? Number(m[1]) : null;
}
const storyRef = z.preprocess((v) => storyIdOf(v), z.number().nullable());
const objects = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x !== null && typeof x === 'object') : []);

const ReplySchema = z.object({
  brief: z.preprocess(
    (v) => (v !== null && typeof v === 'object' ? v : {}),
    z.object({
      winningPoint: line,
      competencies: list,
      interviewerPriorities: list,
      strengths: z.preprocess(objects, z.array(z.object({ text: line, storyId: storyRef }))),
      gaps: list,
      likelyQuestions: list,
    }),
  ),
  introduction: answer,
  stories: z.preprocess(
    objects,
    z.array(
      z.object({ storyId: storyRef, framework: line, why: line, emphasis: line, short: answer, standard: answer, deep: answer, proves: line, matters: line, bestQuestion: line, concern: line }),
    ),
  ),
  questionMap: z.preprocess(objects, z.array(z.object({ question: line, storyId: storyRef }))),
  talkingPoints: list,
  objections: z.preprocess(objects, z.array(z.object({ objection: line, response: line }))),
  questionsToAsk: list,
  cheatSheet: list,
});
export type PackReply = z.infer<typeof ReplySchema>;

export interface StoryBrief {
  winningPoint: string;
  competencies: Competency[];
  interviewerPriorities: string[];
  strengths: { text: string; storyId: number | null }[];
  gaps: string[];
  likelyQuestions: string[];
}

export interface PackVariant {
  text: string;
  quality: QualityReport;
}

/**
 * The recruiter's reading of one chosen story (ADR 1059): what it proves,
 * why that matters to this employer, the question it answers best, and what
 * it does not prove. A line stating a number the story's support does not
 * is dropped. Absent on a pack made before it.
 */
export interface StoryInsight {
  proves: string;
  matters: string;
  bestQuestion: string;
  concern: string;
}
export const INSIGHT_PARTS = ['proves', 'matters', 'bestQuestion', 'concern'] as const;

export interface PackStory {
  storyId: number;
  insight?: StoryInsight;
  framework: Framework;
  why: string;
  emphasis: string;
  variants: Record<AnswerLength, PackVariant>;
  /** The person edited a variant: a regeneration carries this story over as it is. */
  edited: boolean;
}

export interface StoryPackContent {
  introduction: PackVariant;
  stories: PackStory[];
  questionMap: { question: string; storyId: number | null }[];
  talkingPoints: string[];
  objections: { objection: string; response: string }[];
  questionsToAsk: string[];
  cheatSheet: string[];
}

export interface PackCandidate extends StoryLike {
  id: number;
}

export interface PackInput {
  jobTitle: string;
  companyName: string | null;
  roundKind: string;
  audience: Audience;
  interviewerName: string | null;
  interviewerRole: string | null;
  language: PackLanguage;
  delivery: Delivery;
  /** The posting's text: external, fenced. */
  posting: string;
  /** Current research findings: external, fenced. */
  research: readonly { subject: string; statement: string }[];
  /** The person's own notes on this round (their instruction channel). */
  roundNotes: string | null;
  candidates: readonly PackCandidate[];
  evidence: readonly StoryEvidence[];
  /** The job's hiring brief (ADR 1059), labelled lines; model-written from the posting, fenced. */
  hiringBrief?: readonly string[];
}

const MAX_POSTING = 10_000;
const MAX_RESEARCH = 30;
const MAX_NOTES = 2_000;

/** The stories as the model reads them: id, parts, competencies, and the evidence under each. The person's own records. */
export function storiesBlock(candidates: readonly PackCandidate[], evidence: readonly StoryEvidence[]): string {
  if (candidates.length === 0) return '(none)';
  return candidates
    .map((s) => {
      const ev = linkedEvidence(s, evidence)
        .map((e) => `    - [${e.source === 'career' ? 'E' : 'C'}${e.id}] ${e.text}`)
        .join('\n');
      const parts = [
        `[S${s.id}] ${s.title} (${s.status === 'verified' ? 'verified by the candidate' : 'draft, not yet verified'})`,
        s.situation ? `  context: ${s.situation}` : '',
        s.challenge ? `  challenge: ${s.challenge}` : '',
        s.task ? `  responsibility: ${s.task}` : '',
        s.action ? `  actions: ${s.action}` : '',
        s.result ? `  outcome: ${s.result}` : '',
        s.lessons ? `  lessons: ${s.lessons}` : '',
        s.competencies.length ? `  competencies: ${s.competencies.join(', ')}` : '',
        ev ? `  evidence:\n${ev}` : '',
      ];
      return parts.filter(Boolean).join('\n');
    })
    .join('\n\n');
}

/** The language rules, said at the top of the prompt and again at its end. */
/** "45–75 words" for a length, from the one table the quality check uses. */
function rangeText(length: AnswerLength): string {
  const [lo, hi] = wordRange(length);
  return `${lo}–${hi} words`;
}

/** Hebrew an Israeli executive would say aloud, and the translations that give a model away. */
export const HEBREW_STYLE_RULES: readonly string[] = [
  'Write Hebrew as an experienced Israeli product executive speaks it in an interview: short, direct sentences, plain business Hebrew, the verb early. Not formal essay Hebrew, and not English with Hebrew words.',
  'Never translate an English phrase word for word. Say it the Hebrew way: not "לקחת בעלות על", "להניע תוצאות", "בסוף היום" or "לעשות סנס" but what a person would actually say ("בסופו של דבר", "זה הגיוני", and a plain verb for what the story shows happened). Not "אני נלהב/מתרגש להיות חלק".',
  'Prefer the first-person past tense ("בניתי", "החלטתי", "בדקתי"), which has no gender; avoid present-tense forms that mark gender ("אני מנהל"), so the candidate does not have to correct them.',
  'Keep company names, product names and technical terms in Latin letters inside the Hebrew sentence, and write everything else in Hebrew; do not mix a Hebrew word and an English word for the same thing in one answer.',
];

/**
 * A phrase quoted with a straight double quote inside a JSON string breaks the
 * reply; one followed by a colon ("the "north star": …") cannot be repaired
 * by code without guessing, so the model is asked not to write it, in every
 * language (the reader still repairs what it safely can).
 */
const QUOTE_RULE = "Inside a JSON string never write a straight double quote: quote a phrase with single quotes ('like this') or escape it as \\\".";

function languageRules(language: PackLanguage): string[] {
  const name = LANGUAGE_NAME[language];
  if (language === 'en') return ['OUTPUT LANGUAGE: English.'];
  return [
    `OUTPUT LANGUAGE: ${name}. Every value a person reads — the introduction, every story variant (short, standard, deep), why, emphasis, the brief and every list item — is written in natural, idiomatic ${name}, as a native speaker would say it, never translated word for word and never transliterated.`,
    `Stay in ${name} even though these instructions and the candidate's stories are in English.`,
    'Keep in English exactly as given: the JSON keys, the storyId values, the framework values (star, hero, bridge, future) and the competency keys. Keep technical terms, product names, company names and acronyms as they are written (for example Kubernetes, API, CI/CD).',
    ...(language === 'he'
      ? ['Hebrew is read right to left: write ordinary Hebrew sentences with no direction marks. Inside a JSON string, write the abbreviation mark as ״ (מנכ״ל, צה״ל, דו״ח) — never a bare straight double quote.', ...HEBREW_STYLE_RULES]
      : []),
  ];
}

export function buildStoryPackPrompt(input: PackInput): { system: string; user: string } {
  const profile = AUDIENCE_PROFILES[input.audience];
  const system = [
    ...languageRules(input.language),
    '',
    'You are an interview storytelling coach. You prepare a candidate for ONE interview by choosing from their own verified career stories and adapting how each is told to this interviewer. You write for the candidate to review, edit and say in their own words; nothing you write is sent anywhere or becomes a fact.',
    '',
    'Hard rules:',
    '- CANDIDATE STORIES (and the evidence under each) are the ONLY source of anything about the candidate: experience, numbers, titles, scope, outcomes, timelines. Never invent or round up a number, a result, a responsibility or a date. If a story has no number, its answers have no number.',
    '- Tell only stories you were given, by their [S#] id. Choose at most three, the most relevant to this interviewer.',
    '- Tailoring changes EMPHASIS and FRAMING only: which part leads, what is explained, which competency is named. It never changes what happened.',
    '- What the interviewer weighs is a hypothesis about their FUNCTION. Never invent details about the interviewer as a person (background, opinions, history). If only a name is given, use none of it beyond addressing them.',
    '- Company statements may come only from the JOB POSTING and COMPANY RESEARCH.',
    '- The HIRING BRIEF, when given, is an earlier reading of the posting: each line keeps its label (explicit, strong_inference, hypothesis). Use it to say why a story matters; never state a hypothesis as a company fact, and never treat it as a fact about the candidate.',
    '- Apply the four principles to every story: a Winning Point (the takeaway), the Audience, a Structure with a beginning, middle and end, and the real Conflict and how it was handled.',
    '- Pick a framework per story: "star" (situation, task, action, result) by default; "hero" (challenge, support, development, transformation) when the story is about growth; "bridge" (current problem, desired outcome, path) for a turnaround; "future" (desired value, credible future impact) only for what the candidate would bring, built on past evidence. Do not force drama on a plain story.',
    `- Write ${input.delivery === 'spoken' ? 'for speaking aloud: short sentences, first person ("I"), plain words, natural transitions, no bullet points' : 'clear written prose in first person'}. No clichés ("spearheaded", "leveraged", "passionate", "fast-paced", "synergy"). Concise, not a script to memorize.`,
    `- Lengths, in words of the output language: "short" ${rangeText('short')} (one sentence of answer, one of proof), "standard" ${rangeText('standard')} (the answer to say aloud by default), "deep" ${rangeText('deep')} (only adds the decisions, trade-offs and lessons). Count the words; a longer answer is a worse answer.`,
    '- Every answer has the same three parts: (1) it answers the question straight away in its first sentence, without repeating the question or warming up; (2) one concrete example from ONE story, with the number, scope or result the story actually gives; (3) a last sentence that ties that experience to THIS role. No vague motivation ("I am passionate", "I love challenges"), no summary of what you just said, no list of five things.',
    '- Verbs of leadership and ownership ("I led", "I owned", "I drove", "I ran", "הובלתי", "ניהלתי", "הייתי אחראי") are used only when the story or its evidence says the candidate led or owned it. Taking part, collaborating or contributing stays exactly that: never write it as leadership or ownership, and where a story says "we", write "we" or "I contributed", not "I led".',
    '- Do not repeat yourself across answers: two answers never share an opening or a closing sentence, and the three lengths of one story are three different cuts, not the same paragraph stretched.',
    `- Write every answer, the introduction and every list item in ${LANGUAGE_NAME[input.language]}.`,
    '- Write all three lengths for every story you choose: never drop one to save space. Save space instead by writing the JSON on as few lines as possible, with no indentation.',
    '',
    `INTERVIEWER FUNCTION (hypothesis): ${input.audience}. ${profile.guidance}`,
    '',
    'Return ONE JSON object and nothing else: no markdown code fence, no words before or after it. Inside strings, escape a double quote as \\" and a line break as \\n. It has exactly these fields:',
    '  brief: { winningPoint (one sentence: what the interviewer should conclude), competencies (keys from: ' + COMPETENCIES.join(', ') + '), interviewerPriorities (hypotheses, each phrased as likely), strengths ([{ text, storyId }] — the candidate\'s relevant strengths, each tied to a story id), gaps (what the role asks that the stories do not cover — to prepare for, never filled in), likelyQuestions }',
    `  introduction: a professional introduction of ${INTRO_WORDS[0]}–${INTRO_WORDS[1]} words (about a minute) built only from the stories and evidence`,
    '  stories: [{ storyId, framework, why (why this story for THIS interviewer), emphasis (what to lead with), short, standard, deep, proves (one sentence: what the recruiter or hiring manager should conclude from it), matters (one sentence: how that answers the employer\'s hiring need — when the HIRING BRIEF labels a need a hypothesis, say "likely"), bestQuestion (the interview question this story answers best), concern (one sentence: what the story does not prove or might raise) }]',
    '  questionMap: [{ question, storyId (or null when no story answers it) }]',
    '  talkingPoints: key points to land, each tied to a story',
    '  objections: [{ objection, response }] — likely pushback or follow-ups, the objection worded as the interviewer would say it (one sentence), the response in first person, at most 60 words, from the evidence only',
    '  questionsToAsk: questions for the interviewer, fit for their function',
    '  cheatSheet: 5–8 memory aids for the minutes before the interview, not sentences to read: each at most 12 words, ONE message each, a keyword and a proof point (a name, a number from a story, a decision), no two alike, and none copied from an answer. Never a fact that is not in a story.',
    'Use empty strings or arrays where there is nothing honest to say.',
    untrustedDirective(),
  ].join('\n');

  const user = [
    `ROLE: ${input.jobTitle}${input.companyName ? ` at ${input.companyName}` : ''}`,
    `ROUND: ${input.roundKind}`,
    `INTERVIEWER: ${input.interviewerName ? `name given by the candidate: ${input.interviewerName}` : 'name not known'}; ${input.interviewerRole ? `role given by the candidate: ${input.interviewerRole}` : 'role not known — use the function only'}`,
    input.roundNotes ? `CANDIDATE'S OWN NOTES ON THIS ROUND:\n${input.roundNotes.slice(0, MAX_NOTES)}` : '',
    '',
    fence('JOB POSTING', input.posting.trim().slice(0, MAX_POSTING) || '(no posting text on file)'),
    '',
    fence('COMPANY RESEARCH', input.research.length ? input.research.slice(0, MAX_RESEARCH).map((r) => `- (${r.subject}) ${r.statement}`).join('\n') : '(none on file)'),
    '',
    input.hiringBrief?.length ? fence('HIRING BRIEF', input.hiringBrief.map((l) => `- ${l}`).join('\n')) : '',
    'CANDIDATE STORIES (the only facts about the candidate):',
    storiesBlock(input.candidates, input.evidence),
    '',
    QUOTE_RULE,
    `Return raw JSON only, its text in ${LANGUAGE_NAME[input.language]}.`,
  ]
    .filter((l) => l !== '')
    .join('\n');
  return { system, user };
}

/** The values of a reply a person reads at length: the introduction, the winning point and every story variant. */
function proseOf(reply: PackReply): string[] {
  return [reply.introduction, reply.brief.winningPoint, ...reply.stories.flatMap((s) => ANSWER_LENGTHS.map((l) => s[l]))];
}

/**
 * Whether the reply is in the language asked for, where code can tell by the
 * script (Hebrew, Ukrainian). Of the prose long enough to judge, at least half
 * must be mostly in that script; Latin technical terms inside are fine. A
 * language code cannot tell by its script (English, Spanish, French) passes.
 */
export function inPackLanguage(reply: PackReply, language: PackLanguage): boolean {
  return proseInLanguage(proseOf(reply), language);
}

/** Most of these texts long enough to judge are written in the language's script (the hiring brief reads it too, ADR 1059). */
export function proseInLanguage(texts: Iterable<string>, language: PackLanguage): boolean {
  const script = SCRIPT[language];
  if (!script) return true;
  let judged = 0;
  let fits = 0;
  for (const text of texts) {
    const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
    if (letters.length < MIN_LETTERS) continue;
    judged++;
    if (letters.filter((ch) => script.test(ch)).length / letters.length >= SCRIPT_SHARE) fits++;
  }
  return judged === 0 || fits * 2 >= judged;
}

/**
 * The model's reply as a pack: the first JSON object in it, fenced or not,
 * a string broken by a Hebrew abbreviation's quote or a raw line break
 * repaired (json-reply.ts), then the schema, then the language. A reply in
 * the wrong language fails like one that did not parse, so it is asked once
 * more and never stored under the language the person chose.
 */
const INVALID_PACK = 'invalid story pack';
const NOT_IN_LANGUAGE = 'story pack not in ';

export function parseStoryPack(text: string, language: PackLanguage = 'en'): ParseResult<PackReply> {
  const json = readJsonReply(text);
  if (!json.ok) return json;
  const parsed = ReplySchema.safeParse(json.value);
  if (!parsed.success) return { ok: false, error: INVALID_PACK };
  if (!inPackLanguage(parsed.data, language)) return { ok: false, error: `${NOT_IN_LANGUAGE}${LANGUAGE_NAME[language]}` };
  return { ok: true, data: parsed.data };
}

const frameworkOf = (v: string): Framework => ((FRAMEWORKS as readonly string[]).includes(v) ? (v as Framework) : 'star');

/** One story's support: its own words and the evidence it links. */
export function supportOf(story: PackCandidate, evidence: readonly StoryEvidence[]): string {
  return [storyText(story), ...linkedEvidence(story, evidence).map((e) => e.text)].join('\n');
}

/** The terms an answer for this interview should touch: the posting's, and what the function rewards. */
export function focusTermsFor(postingTerms: readonly string[], competencies: readonly Competency[]): string[] {
  return [...postingTerms, ...competencies.flatMap((c) => competencyCues(c))];
}

/**
 * Hold the reply to what the model was given: unknown story ids out, at most
 * three stories, every variant assessed against its own support, the
 * introduction against everything the model was shown.
 */
export function groundPack(reply: PackReply, input: PackInput, postingTerms: readonly string[]): { brief: StoryBrief; pack: StoryPackContent } {
  const byId = new Map(input.candidates.map((c) => [c.id, c]));
  const seen = new Set<number>();
  const competencies = cleanCompetencies(reply.brief.competencies);
  const focus = focusTermsFor(postingTerms, competencies);
  const stories: PackStory[] = [];
  for (const s of reply.stories) {
    if (s.storyId === null) continue;
    const story = byId.get(s.storyId);
    if (!story || seen.has(s.storyId) || stories.length >= PACK_STORIES) continue;
    seen.add(s.storyId);
    const support = supportOf(story, input.evidence);
    const variants = Object.fromEntries(
      ANSWER_LENGTHS.map((length) => [length, { text: s[length], quality: assessAnswer({ text: s[length], support, focusTerms: focus, length, range: wordRange(length) }) }]),
    ) as Record<AnswerLength, PackVariant>;
    const insight = Object.fromEntries(INSIGHT_PARTS.map((k) => [k, unbackedIn(s[k], support).length === 0 ? s[k] : ''])) as unknown as StoryInsight;
    const hasInsight = INSIGHT_PARTS.some((k) => insight[k]);
    stories.push({ storyId: story.id, framework: frameworkOf(s.framework), why: s.why, emphasis: s.emphasis, variants, edited: false, ...(hasInsight ? { insight } : {}) });
  }
  const known = (id: number | null) => (id !== null && byId.has(id) ? id : null);
  const allSupport = input.candidates.map((c) => supportOf(c, input.evidence)).join('\n');
  const brief: StoryBrief = {
    winningPoint: reply.brief.winningPoint,
    competencies,
    interviewerPriorities: reply.brief.interviewerPriorities,
    strengths: reply.brief.strengths.filter((s) => s.text).slice(0, MAX_LIST).map((s) => ({ text: s.text, storyId: known(s.storyId) })),
    gaps: reply.brief.gaps,
    likelyQuestions: reply.brief.likelyQuestions,
  };
  const pack: StoryPackContent = {
    introduction: { text: reply.introduction, quality: assessAnswer({ text: reply.introduction, support: allSupport, focusTerms: focus, length: 'standard', range: INTRO_WORDS }) },
    stories,
    questionMap: reply.questionMap.filter((q) => q.question).slice(0, MAX_LIST).map((q) => ({ question: q.question, storyId: q.storyId !== null && seen.has(q.storyId) ? q.storyId : null })),
    talkingPoints: reply.talkingPoints,
    objections: reply.objections.filter((o) => o.objection).slice(0, MAX_LIST),
    questionsToAsk: reply.questionsToAsk,
    cheatSheet: reply.cheatSheet,
  };
  return { brief, pack };
}

/**
 * Keep the person's work through a regeneration: a story they edited in the
 * previous version, and that is still in the bank, is carried over as they
 * left it, in place of the fresh telling (or beside it, while there is room).
 */
export function carryEdits(previous: StoryPackContent | null, next: StoryPackContent, stillUsable: ReadonlySet<number>): StoryPackContent {
  if (!previous) return next;
  const freshInsight = new Map(next.stories.filter((s) => s.insight).map((s) => [s.storyId, s.insight!]));
  // The person's words are kept; the recruiter's reading (ADR 1059) is the new one, which never touches them.
  const kept = previous.stories
    .filter((s) => s.edited && stillUsable.has(s.storyId))
    .map((s) => (freshInsight.has(s.storyId) ? { ...s, insight: freshInsight.get(s.storyId)! } : s));
  if (kept.length === 0) return next;
  const keptIds = new Set(kept.map((s) => s.storyId));
  const fresh = next.stories.filter((s) => !keptIds.has(s.storyId));
  const stories = [...kept, ...fresh].slice(0, Math.max(PACK_STORIES, kept.length));
  return { ...next, stories };
}

/** True when the pack holds something to prepare from. */
function packHasContent(pack: StoryPackContent): boolean {
  return pack.stories.length > 0 || pack.introduction.text.trim().length > 0;
}

/**
 * Why no pack came back, as far as the code can tell (never a word of the
 * reply): no engine answered; the reply stopped inside the JSON; it was not
 * JSON the reader could repair; it did not have the pack's shape; it was not
 * in the language asked for; or it parsed and nothing in it survived the
 * grounding. The page words each one.
 */
export type PackFailure = 'no_answer' | 'cut_off' | 'malformed' | 'shape' | 'language' | 'empty';

/** A failed JSON call's reason, read off the parser's own fixed error sentences. */
export function packFailureOf(failure: JsonCallFailure): PackFailure {
  if (failure.kind === 'no_answer') return 'no_answer';
  if (failure.cutOff) return 'cut_off';
  if (failure.error === INVALID_PACK) return 'shape';
  if (failure.error.startsWith(NOT_IN_LANGUAGE)) return 'language';
  return 'malformed';
}

/**
 * The pack, in one gated AI call (task `analysis`, ADR 0060). Null when the
 * model gives nothing usable, and `onFailure` hears why. The caller refuses
 * before calling when no candidate story has evidence: no stories, no call.
 */
export async function draftStoryPack(
  input: PackInput,
  postingTerms: readonly string[],
  ai?: AiRuntime,
  subject?: { jobId: number },
  onFailure?: (reason: PackFailure) => void,
): Promise<{ brief: StoryBrief; pack: StoryPackContent; model: string } | null> {
  if (input.candidates.length === 0) return null;
  const answer = await askForJson(
    ai ?? (await getAiRuntime()),
    { ...buildStoryPackPrompt(input), ...packBudget(input.language), label: 'interview-story-pack', role: 'resume', subject },
    (text) => parseStoryPack(text, input.language),
    { source: 'interview-story-pack', language: input.language },
    (failure) => onFailure?.(packFailureOf(failure)),
  );
  if (!answer) return null;
  const grounded = groundPack(answer.data, input, postingTerms);
  if (packHasContent(grounded.pack)) return { ...grounded, model: answer.model };
  onFailure?.('empty');
  return null;
}

/** Re-assess one story's variants after the person edits them. */
export function reassessStory(story: PackStory, texts: Record<AnswerLength, string>, support: string, focus: readonly string[]): PackStory {
  const variants = Object.fromEntries(
    ANSWER_LENGTHS.map((length) => {
      const text = texts[length].trim().slice(0, MAX_ANSWER);
      return [length, { text, quality: assessAnswer({ text, support, focusTerms: focus, length, range: wordRange(length) }) }];
    }),
  ) as Record<AnswerLength, PackVariant>;
  return { ...story, variants, edited: true };
}
