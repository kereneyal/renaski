/*
 * Which language a posting is written in, well enough to say so (TASKS S20):
 * the comparison, its suggestions and the letter are written for English, and
 * a German or Ukrainian posting read as if it were English gives advice that
 * misses and a letter in the wrong language. Descriptions arrive in German,
 * Polish, French, Swedish, Ukrainian (country-search-plan §7.2). Pure: the
 * commonest function words of each language, counted — no model, no package.
 */

import { t } from './i18n/t';

export interface TextLanguage {
  code: string;
  name: string;
}

/** Function words a posting cannot avoid, and nothing a tech term could be. */
const STOPWORDS: Record<string, { name: string; words: string[] }> = {
  en: { name: 'English', words: ['the', 'and', 'with', 'you', 'for', 'our', 'are', 'will', 'your', 'have', 'we', 'of', 'to', 'in', 'is'] },
  de: { name: 'German', words: ['und', 'die', 'der', 'mit', 'für', 'wir', 'sie', 'das', 'ist', 'bei', 'ein', 'eine', 'auf', 'dich', 'du'] },
  pl: { name: 'Polish', words: ['i', 'w', 'z', 'na', 'do', 'oraz', 'się', 'jest', 'dla', 'nie', 'jak', 'będzie', 'pracy', 'lub', 'od'] },
  fr: { name: 'French', words: ['et', 'le', 'la', 'les', 'des', 'de', 'vous', 'pour', 'une', 'du', 'nous', 'est', 'dans', 'avec', 'sur'] },
  es: { name: 'Spanish', words: ['y', 'el', 'la', 'los', 'las', 'de', 'para', 'con', 'una', 'que', 'por', 'del', 'en', 'tu', 'nuestro'] },
  nl: { name: 'Dutch', words: ['en', 'de', 'het', 'een', 'van', 'voor', 'met', 'je', 'wij', 'we', 'jij', 'zijn', 'op', 'te', 'ons'] },
  sv: { name: 'Swedish', words: ['och', 'att', 'som', 'för', 'med', 'på', 'är', 'vi', 'du', 'av', 'en', 'ett', 'har', 'till', 'dig'] },
  it: { name: 'Italian', words: ['e', 'il', 'la', 'di', 'per', 'con', 'che', 'un', 'una', 'del', 'della', 'sono', 'nel', 'ai', 'gli'] },
  pt: { name: 'Portuguese', words: ['e', 'o', 'a', 'de', 'para', 'com', 'que', 'um', 'uma', 'do', 'da', 'em', 'os', 'nos', 'você'] },
  uk: { name: 'Ukrainian', words: ['і', 'та', 'в', 'з', 'на', 'що', 'для', 'від', 'до', 'або', 'ми', 'ви', 'це', 'буде', 'роботи'] },
  ru: { name: 'Russian', words: ['и', 'в', 'с', 'на', 'что', 'для', 'от', 'до', 'или', 'мы', 'вы', 'это', 'будет', 'работы', 'не'] },
};

/** Letters one of the two Cyrillic languages has and the other does not. */
const UKRAINIAN_ONLY = /[іїєґ]/i;
const RUSSIAN_ONLY = /[ыэъё]/i;
/** The head of a posting says what language it is in; the rest only costs time. */
const SAMPLE_CHARS = 4_000;
/** Fewer function words than this and the text is a list of names, not prose. */
const MIN_HITS = 8;
/**
 * Hebrew is told by its words, not by function words: its short words ride as
 * prefixes on the next one (ו, ה, ב, ל), so a word list misses most of them.
 * A word here is a run of at least two Hebrew letters; a lone letter after a
 * slash or a maqaf (דרוש/ה, ב־React) belongs to the word beside it.
 */
const HEBREW_WORD = /^[\u05D0-\u05EA]{2,}$/u;
const HEBREW_PIECE = /^[\u05D0-\u05EA]$/u;
/** A short posting in Hebrew still says it: "דרושה אחות מוסמכת למחלקה פנימית". */
const MIN_HEBREW_WORDS = 4;
/** Hebrew prose with English tool names in it: most of the words are Hebrew. */
const HEBREW_SHARE = 0.6;
/** And a phrase among them: a title and a city ("אחות מוסמכת, תל אביב") are labels, not a posting. */
const HEBREW_RUN = 3;
/**
 * A mixed posting, Hebrew sentences beside English titles and tools: enough
 * Hebrew words, and a run of them unbroken by punctuation. A name or a place
 * ("תל אביב", "דנה כהן") is two or three words; a sentence is longer.
 */
const MIXED_HEBREW_WORDS = 6;
const MIXED_HEBREW_RUN = 4;
const MIXED_HEBREW_SHARE = 0.15;

/** How much of the text is Hebrew: its words, all words, the longest unbroken run. */
function hebrewCount(sample: string): { hebrew: number; words: number; run: number } {
  let hebrew = 0;
  let words = 0;
  let run = 0;
  for (const clause of sample.split(/[.,;:!?()\[\]|•\n\r\t"״]+/u)) {
    let current = 0;
    for (const token of clause.match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (HEBREW_PIECE.test(token)) continue;
      words += 1;
      if (HEBREW_WORD.test(token)) {
        hebrew += 1;
        current += 1;
        run = Math.max(run, current);
      } else current = 0;
    }
  }
  return { hebrew, words, run };
}

/**
 * Whether the text is in Hebrew (`hebrew`), carries a Hebrew body beside
 * another language (`mixed`), or neither as far as can be told (null): a word
 * or a place in Hebrew is not a Hebrew posting, and three words decide nothing.
 */
export function hebrewReading(text: string): 'hebrew' | 'mixed' | null {
  const { hebrew, words, run } = hebrewCount(text.slice(0, SAMPLE_CHARS));
  if (words === 0) return null;
  if (hebrew >= MIN_HEBREW_WORDS && run >= HEBREW_RUN && hebrew >= words * HEBREW_SHARE) return 'hebrew';
  if (hebrew >= MIXED_HEBREW_WORDS && run >= MIXED_HEBREW_RUN && hebrew >= words * MIXED_HEBREW_SHARE) return 'mixed';
  return null;
}

export function textLanguage(text: string): TextLanguage | null {
  const sample = text.slice(0, SAMPLE_CHARS).toLowerCase();
  if (hebrewReading(sample) === 'hebrew') return { code: 'he', name: 'Hebrew' };
  const words = sample.match(/[\p{L}]+/gu) ?? [];
  const counts = new Map<string, number>();
  for (const [code, { words: list }] of Object.entries(STOPWORDS)) {
    const set = new Set(list);
    counts.set(code, words.filter((w) => set.has(w)).length);
  }
  let best: string | null = null;
  for (const [code, n] of counts) if (best === null || n > counts.get(best)!) best = code;
  if (best === null || counts.get(best)! < MIN_HITS) return null;
  // Ukrainian and Russian share most short words; the alphabet decides.
  if (best === 'uk' || best === 'ru') {
    if (UKRAINIAN_ONLY.test(sample) && !RUSSIAN_ONLY.test(sample)) best = 'uk';
    else if (RUSSIAN_ONLY.test(sample) && !UKRAINIAN_ONLY.test(sample)) best = 'ru';
  }
  return { code: best, name: STOPWORDS[best]!.name };
}

/**
 * The sentence the comparison and the letter show when the posting is not in
 * English; null when it is, or when too little prose says which language.
 */
export function notEnglishNotice(postingText: string): string | null {
  const language = textLanguage(postingText);
  // Part of it in Hebrew, the rest English or too little to say: worded as a likelihood, never as a finding.
  if ((language === null || language.code === 'en') && hebrewReading(postingText) === 'mixed') return t('target.partlyHebrew');
  if (language === null || language.code === 'en') return null;
  // The message names the language itself, by its code: a translation declines it where its sentence needs.
  return t('target.notEnglish', { code: language.code });
}
