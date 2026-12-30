import { normalizeTitleText } from '../discover/titles';

/*
 * Text folding for occupation matching, in Hebrew and English. Pure.
 *
 * Hebrew job titles are written several ways for the same job: with niqqud
 * or without, with gershayim (סמנכ"ל, סמנכ״ל, סמנכל), and in a gender-
 * inclusive form (דרוש/ה, אח/ות, קופאי/ת, מוסמך(ת)). All of them fold to
 * the base word here, so the taxonomy lists a title once per gender and
 * never once per spelling.
 */

const NIQQUD = /[\u0591-\u05C7]/gu;
/** A geresh or gershayim between two Hebrew letters: סמנכ"ל → סמנכל, רו״ח → רוח. */
const INNER_QUOTE = /(?<=\p{Script=Hebrew})["'\u05F3\u05F4\u201C\u201D\u2019]+(?=\p{Script=Hebrew})/gu;
/** A gender ending after a slash or in brackets: נהג/ת, אח/ות, מוסמך (ת), עובד/ת. */
const GENDER_ENDING = /(?<=\p{Script=Hebrew})\s*(?:\/\s*|\(\s*)(?:ית|ות|יות|ים|ה|ת)\s*\)?(?![\p{Script=Hebrew}])/gu;

export function foldOccupationText(text: string): string {
  const hebrew = text
    .normalize('NFKC')
    .replace(NIQQUD, '')
    .replace(INNER_QUOTE, '')
    .replace(GENDER_ENDING, '');
  return normalizeTitleText(hebrew);
}

export function tokens(folded: string): string[] {
  return folded.length === 0 ? [] : folded.split(' ');
}

const HEBREW_WORD = /^\p{Script=Hebrew}+$/u;
/** One or two of the letters Hebrew writes as a prefix: ו, ה, ב, ל, מ, ש, כ (ולנהג, והאחות). */
const HEBREW_PREFIX = /^[והבלמשכ]{1,2}/u;

/** A title word that is the synonym's word, or that word under a Hebrew prefix. */
export function tokenMatches(word: string, wanted: string, allowPrefix: boolean): boolean {
  if (word === wanted) return true;
  if (!allowPrefix || !HEBREW_WORD.test(wanted) || word.length <= wanted.length) return false;
  const prefix = word.slice(0, word.length - wanted.length);
  return word.endsWith(wanted) && HEBREW_PREFIX.test(prefix) && prefix.match(HEBREW_PREFIX)![0] === prefix;
}

export interface Span {
  start: number;
  end: number;
}

/** Every place the phrase's words stand in a row in the text's words; a Hebrew word may carry its prefix (לבית, ליסודי). Synonyms are written bare. */
export function findPhrase(haystack: readonly string[], phrase: readonly string[]): Span[] {
  const spans: Span[] = [];
  if (phrase.length === 0) return spans;
  for (let i = 0; i + phrase.length <= haystack.length; i++) {
    let ok = true;
    for (let j = 0; j < phrase.length; j++) {
      if (!tokenMatches(haystack[i + j]!, phrase[j]!, true)) {
        ok = false;
        break;
      }
    }
    if (ok) spans.push({ start: i, end: i + phrase.length });
  }
  return spans;
}
