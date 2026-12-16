/*
 * Checks a story pack can fail without anyone reading Hebrew (pure).
 *
 * They catch what is countable: an answer too long to say aloud, the same
 * sentence told twice, a cheat sheet that is a second copy of the answers, a
 * Hebrew answer that is mostly English words, a stock phrase that reads as
 * translated, a claim with no support. They cannot say whether Hebrew sounds
 * natural: that is a person's reading (docs/hebrew-editorial-checklist.md).
 */
import { unbackedIn } from './numbers';
import { wordRange, ANSWER_LENGTHS, INTRO_WORDS, type AnswerLength } from './quality';
import type { PackLanguage, StoryPackContent } from './pack';

export type HygieneCode = 'too_long' | 'empty' | 'repeated' | 'cheat_count' | 'cheat_long' | 'cheat_copy' | 'english_heavy' | 'stock_phrase' | 'unsupported' | 'leadership';

export interface HygieneFinding {
  code: HygieneCode;
  /** Where, as data: "S12 · standard", "introduction", "pushback 2", "cheat 3". */
  where: string;
  /** A number or a phrase, depending on the code. */
  detail?: string;
}

export const CHEAT_MIN = 5;
export const CHEAT_MAX = 8;
const CHEAT_WORDS = 14;
const OBJECTION_WORDS = 90;
const OVER = 1.25;

/** Words of leadership or ownership, in English and Hebrew. */
const LEADERSHIP = /\b(?:led|lead|leading|owned|owning|drove|ran|headed|spearheaded|managed|directed)\b|הובלתי|ניהלתי|הוביל|ניהל|הייתי אחראי|הייתי אחראית|אחריות מלאה|בעלות על/u;
/** A story or its evidence says the candidate led or owned something. */
const LEADERSHIP_SUPPORT = /\b(?:led|lead|leading|owned|owner|drove|ran|headed|managed|directed|responsible|ownership)\b|הוביל|הובל|ניהל|אחראי|אחריות|בעלות|מנהל/u;
const SIMILAR = 0.5;
const COPIED = 0.7;
const ENGLISH_SHARE = 0.35;

/** Phrases a model writes in Hebrew when it translates an English idiom or a corporate cliché. */
export const HEBREW_STOCK_PHRASES: readonly string[] = [
  'לקחת בעלות על', 'לקחתי בעלות', 'להניע תוצאות', 'בסוף היום', 'לעשות סנס', 'אני נלהב', 'אני נלהבת', 'אני מתרגש להצטרף', 'אני מתרגשת להצטרף',
  'סיפור הצלחה', 'מחוץ לקופסה', 'לנצל את היתרון', 'נקודות מגע', 'ללא ספק אני', 'להביא ערך', 'עבודה בצוות היא', 'תשוקה ל',
];

const tokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

function grams(text: string, n = 3): Set<string> {
  const t = tokens(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= t.length; i++) out.add(t.slice(i, i + n).join(' '));
  return out;
}

/** The share of the smaller text's word triples that the other also holds. */
function overlap(a: string, b: string): number {
  const ga = grams(a);
  const gb = grams(b);
  const smaller = ga.size <= gb.size ? ga : gb;
  const larger = smaller === ga ? gb : ga;
  if (smaller.size < 3) {
    // Reminders are a few words: too short for word triples, so compare the words themselves.
    const ta = new Set(tokens(a));
    const tb = new Set(tokens(b));
    if (ta.size < 2 || tb.size < 2) return 0;
    let both = 0;
    for (const w of ta) if (tb.has(w)) both++;
    return both / (ta.size + tb.size - both) >= 0.8 ? 1 : 0;
  }
  let shared = 0;
  for (const g of smaller) if (larger.has(g)) shared++;
  return shared / smaller.size;
}

const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/** The share of a text's words that are written in Latin letters, ignoring names that are meant to stay Latin. */
export function latinShare(text: string, allowed: readonly string[] = []): number {
  const keep = new Set(allowed.flatMap((a) => tokens(a)));
  const words = text.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return 0;
  const latin = words.filter((w) => /^[A-Za-z][A-Za-z0-9&./+#-]*$/.test(w) && !keep.has(w.toLowerCase())).length;
  return latin / words.length;
}

interface Piece { where: string; text: string; kind: 'answer' | 'objection' | 'cheat'; story?: number }

/**
 * `allowedLatin`: names and terms that are meant to stay in Latin letters (the company, the role, and the
 * story evidence the candidate's own terms come from). `support`: the stories' own text and evidence, the only
 * source of a number or a claim of leadership; without it those two checks are skipped.
 */
export function packHygiene(pack: StoryPackContent, language: PackLanguage, allowedLatin: readonly string[] = [], support = ''): HygieneFinding[] {
  const out: HygieneFinding[] = [];
  const pieces: Piece[] = [];

  if (pack.introduction.text.trim()) {
    pieces.push({ where: 'introduction', text: pack.introduction.text, kind: 'answer' });
    if (wordCount(pack.introduction.text) > Math.round(INTRO_WORDS[1] * OVER)) out.push({ code: 'too_long', where: 'introduction', detail: String(wordCount(pack.introduction.text)) });
  }
  if (pack.introduction.quality.blocked) out.push({ code: 'unsupported', where: 'introduction' });

  for (const story of pack.stories) {
    for (const length of ANSWER_LENGTHS as readonly AnswerLength[]) {
      const variant = story.variants[length];
      const where = `S${story.storyId} · ${length}`;
      if (!variant.text.trim()) {
        if (length !== 'deep') out.push({ code: 'empty', where });
        continue;
      }
      const [, max] = wordRange(length);
      const n = wordCount(variant.text);
      if (n > Math.round(max * OVER)) out.push({ code: 'too_long', where, detail: String(n) });
      if (variant.quality.blocked) out.push({ code: 'unsupported', where });
      if (length === 'standard') pieces.push({ where, text: variant.text, kind: 'answer', story: story.storyId });
    }
  }

  pack.objections.forEach((o, i) => {
    const where = `pushback ${i + 1}`;
    if (!o.response.trim()) out.push({ code: 'empty', where });
    else {
      if (wordCount(o.response) > OBJECTION_WORDS) out.push({ code: 'too_long', where, detail: String(wordCount(o.response)) });
      pieces.push({ where, text: o.response, kind: 'objection' });
    }
  });

  // A number nobody gave, or a claim of leadership the stories do not make, in a reminder or a pushback answer.
  const claimed: { where: string; text: string }[] = [
    ...pack.objections.map((o, i) => ({ where: `pushback ${i + 1}`, text: o.response })),
    ...pack.cheatSheet.map((c, i) => ({ where: `cheat ${i + 1}`, text: c })),
    ...pack.talkingPoints.map((c, i) => ({ where: `point ${i + 1}`, text: c })),
  ];
  if (support.trim()) {
    for (const c of claimed) {
      const numbers = unbackedIn(c.text, support);
      if (numbers.length > 0) out.push({ code: 'unsupported', where: c.where, detail: numbers.join(', ') });
    }
    const supportLeads = LEADERSHIP_SUPPORT.test(support);
    const speaking = [{ where: 'introduction', text: pack.introduction.text }, ...pack.stories.flatMap((st) => ANSWER_LENGTHS.map((l) => ({ where: `S${st.storyId} · ${l}`, text: st.variants[l].text }))), ...claimed];
    if (!supportLeads) for (const c of speaking) if (LEADERSHIP.test(c.text)) out.push({ code: 'leadership', where: c.where });
  }

  const cheat = pack.cheatSheet.filter((c) => c.trim());
  if (pack.cheatSheet.length > 0 && (cheat.length < CHEAT_MIN || cheat.length > CHEAT_MAX)) out.push({ code: 'cheat_count', where: 'cheat sheet', detail: String(cheat.length) });
  const answerSentences = pieces.filter((p) => p.kind !== 'cheat').flatMap((p) => sentencesOf(p.text));
  cheat.forEach((c, i) => {
    const where = `cheat ${i + 1}`;
    if (wordCount(c) > CHEAT_WORDS) out.push({ code: 'cheat_long', where, detail: String(wordCount(c)) });
    const mine = new Set(tokens(c));
    if (mine.size >= 6 && answerSentences.some((s) => tokens(s).filter((w) => mine.has(w)).length / mine.size >= COPIED)) out.push({ code: 'cheat_copy', where });
    pieces.push({ where, text: c, kind: 'cheat' });
  });

  // The same thing said twice: two answers, two pushbacks, two reminders. Variants of one story are expected to overlap and are not compared.
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i]!;
      const b = pieces[j]!;
      if (a.kind === 'cheat' !== (b.kind === 'cheat') || (a.story !== undefined && a.story === b.story)) continue;
      if (overlap(a.text, b.text) >= SIMILAR) out.push({ code: 'repeated', where: `${a.where} / ${b.where}` });
    }
  }

  if (language === 'he') {
    for (const p of pieces) {
      // A reminder of keywords is meant to be Latin; only what is said aloud is checked.
      if (p.kind !== 'cheat' && p.text.length > 40 && latinShare(p.text, [...allowedLatin, support]) > ENGLISH_SHARE) out.push({ code: 'english_heavy', where: p.where });
      for (const phrase of HEBREW_STOCK_PHRASES) if (p.text.includes(phrase)) out.push({ code: 'stock_phrase', where: p.where, detail: phrase });
    }
  }
  return out;
}
