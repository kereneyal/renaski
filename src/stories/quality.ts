import { titleHasKeyword } from '../filter';
import { unbackedIn } from './numbers';
import { namesPersonalContribution } from './model';

/*
 * The story quality readout (ADR 1057). Pure, and transparent: five
 * dimensions on 0–100, weighted by QUALITY_WEIGHTS (initial heuristics, not
 * validated hiring predictions — the page never calls the total a chance of
 * anything), and a list of issues each with a fix.
 *
 * The rule that outranks the total: a number the answer states that its
 * support (the canonical story and its linked evidence) does not state is a
 * BLOCK, whatever the score. A blocked variant is shown with the number named
 * and is never offered as ready to say.
 */

export const QUALITY_WEIGHTS = { relevance: 25, evidence: 25, impact: 20, structure: 15, clarity: 15 } as const;
export type QualityDimension = keyof typeof QUALITY_WEIGHTS;
export const QUALITY_DIMENSIONS = Object.keys(QUALITY_WEIGHTS) as QualityDimension[];

export const ANSWER_LENGTHS = ['short', 'standard', 'deep'] as const;
export type AnswerLength = (typeof ANSWER_LENGTHS)[number];

/** Spoken words per minute the targets assume. */
const WORDS_PER_MINUTE = 150;
/** Seconds each length aims at: 30 s, 60–90 s, 2–3 min. Practice answers are held to these (a typed answer in a practice session). */
const LENGTH_SECONDS: Record<AnswerLength, [number, number]> = { short: [20, 40], standard: [60, 90], deep: [120, 180] };

/**
 * What the Story Pack asks for, in words: the default spoken answer is 60-100 words, the short one half of
 * it, the deep one only when the decisions and trade-offs are the point. The pack's prompt, its quality
 * readout and its page hint read this one table; practice does not.
 */
const SPOKEN_WORDS: Record<AnswerLength, [number, number]> = { short: [30, 60], standard: [60, 100], deep: [120, 180] };
/** The introduction: about 40 to 65 seconds. */
export const INTRO_WORDS: [number, number] = [100, 160];

export type QualityIssueCode =
  | 'unbacked_number'
  | 'no_personal'
  | 'no_outcome'
  | 'no_conflict'
  | 'vague'
  | 'too_long'
  | 'too_short'
  | 'ai_phrasing'
  | 'long_sentences'
  | 'weak_alignment';

export interface QualityIssue {
  code: QualityIssueCode;
  severity: 'block' | 'warn';
  /** What the issue is about: the number, the phrase. */
  detail?: string;
}

export interface QualityReport {
  /** 0–100 weighted total — a writing aid, never a probability. */
  overall: number;
  dims: Record<QualityDimension, number>;
  issues: QualityIssue[];
  blocked: boolean;
}

export interface QualityInput {
  text: string;
  /** The canonical story and its linked evidence: the only support a number has. */
  support: string;
  /** The terms this interview cares about: the posting's, and the cue words of what the interviewer rewards. */
  focusTerms: readonly string[];
  length: AnswerLength;
  /** A range of words to hold the answer to instead of the length's default (the Story Pack's own). */
  range?: readonly [number, number];
}

const OUTCOME_CUES = ['stopped', 'ended', 'ended with', 'finished', 'gone', 'no longer', 'fell', 'dropped', 'rose', 'faster', 'fewer', 'became', 'went from', 'result', 'resulted', 'outcome', 'so that', 'which meant', 'reduced', 'increased', 'improved', 'saved', 'cut', 'grew', 'delivered', 'shipped', 'launched', 'achieved', 'led to', 'impact'];
const CONFLICT_CUES = ['challenge', 'problem', 'issue', 'risk', 'but', 'however', 'conflict', 'disagreed', 'disagreement', 'struggling', 'failing', 'blocked', 'pressure', 'deadline', 'constraint', 'trade-off', 'tradeoff', 'timing out', 'blocking', 'had to change', 'couldn\'t', 'could not', 'afford', 'outage', 'slow', 'broken', 'difficult', 'hard', 'stuck', 'costing', 'failed', 'behind schedule'];
const VAGUE_PHRASES = ['various', 'many things', 'a lot of things', 'stuff', 'etc', 'and so on', 'some things', 'helped with', 'was involved in', 'worked on different'];
const AI_PHRASES = ['spearheaded', 'leveraged', 'synergy', 'synergies', 'delve', 'tapestry', 'fast-paced', 'game-changer', 'game changer', 'seamlessly', 'testament to', 'unwavering', 'passionate about', 'cutting-edge', 'in today\'s', 'navigate the complexities', 'a myriad of'];

// Hebrew cue lists — matched with String.includes() (not titleHasKeyword) because
// Hebrew grammar attaches articles and prepositions without spaces (e.g. האתגר = the challenge).
const OUTCOME_CUES_HE = [
  'תוצאה', 'הוביל ל', 'הביא ל', 'ירד', 'ירדה', 'עלה', 'עלתה',
  'שיפור', 'הפחתה', 'גידול', 'כבר לא', 'פחות', 'יותר',
  'הצלחנו', 'הצלחתי', 'השגנו', 'השגתי', 'סיימנו', 'סיימתי',
  'הושק', 'הושג', 'נמסר', 'הושלם',
];
const CONFLICT_CUES_HE = [
  'אתגר', 'בעיה', 'סיכון', 'אבל', 'עם זאת', 'קשה', 'קושי',
  'כשל', 'נכשל', 'חסם', 'לחץ', 'עיכוב', 'מגבלה', 'מאחר',
  'תקוע', 'נתקענו', 'לא יכולנו', 'לא יכולתי', 'הפסקה', 'שבור',
];
const VAGUE_PHRASES_HE = [
  'שונות', 'שונים', 'הרבה דברים', "וכו'", 'ועוד', 'עזרתי עם',
  'הייתי מעורב', 'הייתי מעורבת', 'עבדתי על דברים שונים',
];
const AI_PHRASES_HE = [
  'מינוף', 'סינרגיה', 'סינרגיות', 'מחולל שינוי', 'ממנף',
  'בשוק של היום', 'ניווט המורכבות', 'ביצועים מיטביים',
];

const LONG_SENTENCE = 30;

const words = (text: string) => text.split(/\s+/).filter(Boolean);
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const isHebrew = (text: string): boolean => /[֐-׿]/.test(text);

function cuesIn(lower: string, cues: readonly string[]): string[] {
  return cues.filter((c) => titleHasKeyword(lower, c));
}

/** For Hebrew text: match cues with includes() since prefixes attach without spaces. */
function hebrewCuesIn(text: string, cues: readonly string[]): string[] {
  return cues.filter((c) => text.includes(c));
}

export function assessAnswer(input: QualityInput): QualityReport {
  const text = input.text.trim();
  const lower = text.toLowerCase();
  const hebrew = isHebrew(text);
  const issues: QualityIssue[] = [];

  const unbacked = unbackedIn(text, input.support);
  for (const n of unbacked) issues.push({ code: 'unbacked_number', severity: 'block', detail: n });
  const evidence = clamp(100 - 50 * unbacked.length);

  const terms = [...new Set(input.focusTerms.map((t) => t.toLowerCase()).filter(Boolean))];
  const hits = terms.filter((t) => titleHasKeyword(lower, t)).length;
  const relevance = terms.length === 0 ? 60 : clamp(40 + 60 * Math.min(1, hits / Math.min(3, terms.length)));
  if (terms.length > 0 && hits === 0) issues.push({ code: 'weak_alignment', severity: 'warn' });

  const outcome =
    cuesIn(lower, OUTCOME_CUES).length > 0 ||
    (hebrew && hebrewCuesIn(text, OUTCOME_CUES_HE).length > 0) ||
    /\d/.test(text);
  const measured = /\d/.test(text) && unbacked.length === 0;
  const personal = namesPersonalContribution(text);
  const impact = clamp((outcome ? 50 : 0) + (measured ? 30 : 0) + (personal ? 20 : 0));
  if (!outcome) issues.push({ code: 'no_outcome', severity: 'warn' });
  if (!personal) issues.push({ code: 'no_personal', severity: 'warn' });

  const conflict =
    cuesIn(lower, CONFLICT_CUES).length > 0 ||
    (hebrew && hebrewCuesIn(text, CONFLICT_CUES_HE).length > 0);
  const parts = sentences(text).length;
  const structure = clamp((conflict ? 45 : 0) + (outcome ? 35 : 0) + (parts >= 3 ? 20 : parts * 7));
  if (!conflict) issues.push({ code: 'no_conflict', severity: 'warn' });

  const count = words(text).length;
  const [lo, hi] = LENGTH_SECONDS[input.length];
  const min = input.range ? input.range[0] : Math.round((lo / 60) * WORDS_PER_MINUTE);
  const max = input.range ? input.range[1] : Math.round((hi / 60) * WORDS_PER_MINUTE);
  let clarity = 100;
  if (count > max * 1.25) {
    issues.push({ code: 'too_long', severity: 'warn', detail: String(count) });
    clarity -= 30;
  } else if (count < min * 0.6) {
    issues.push({ code: 'too_short', severity: 'warn', detail: String(count) });
    clarity -= 20;
  }
  const vague = hebrew
    ? [...cuesIn(lower, VAGUE_PHRASES), ...hebrewCuesIn(text, VAGUE_PHRASES_HE)]
    : cuesIn(lower, VAGUE_PHRASES);
  if (vague.length > 0) {
    issues.push({ code: 'vague', severity: 'warn', detail: vague.slice(0, 3).join(', ') });
    clarity -= 15;
  }
  const ai = hebrew
    ? [...cuesIn(lower, AI_PHRASES), ...hebrewCuesIn(text, AI_PHRASES_HE)]
    : cuesIn(lower, AI_PHRASES);
  if (ai.length > 0) {
    issues.push({ code: 'ai_phrasing', severity: 'warn', detail: ai.slice(0, 3).join(', ') });
    clarity -= 15 * Math.min(2, ai.length);
  }
  const long = sentences(text).filter((s) => words(s).length > LONG_SENTENCE).length;
  if (long > 0) {
    issues.push({ code: 'long_sentences', severity: 'warn', detail: String(long) });
    clarity -= 10 * Math.min(2, long);
  }

  const dims: Record<QualityDimension, number> = { relevance, evidence, impact, structure, clarity: clamp(clarity) };
  const total = QUALITY_DIMENSIONS.reduce((sum, d) => sum + dims[d] * QUALITY_WEIGHTS[d], 0) / QUALITY_DIMENSIONS.reduce((s, d) => s + QUALITY_WEIGHTS[d], 0);
  return { overall: clamp(total), dims, issues, blocked: unbacked.length > 0 };
}

/** The word range the Story Pack aims at for a length, for its prompt, its readout and the page's hint. */
export function wordRange(length: AnswerLength): [number, number] {
  return SPOKEN_WORDS[length];
}
