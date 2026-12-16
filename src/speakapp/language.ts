import { textLanguage } from '../text-language';

/*
 * The language a debrief is written in: the one most of the transcript is in.
 * The prompt is English, and "preserve the transcript language" alone was not
 * enough — measured on Claude Haiku 4.5, a Hebrew interview came back in
 * English every time — so the prompt names the language outright. Pure.
 *
 * The script is counted over the whole transcript, letter by letter, so the
 * English tool names in a Hebrew interview (Playwright, QA) do not decide it,
 * and in a mixed interview the language spoken most wins. Within a script the
 * function-word reader (`text-language.ts`) names the language; when it cannot,
 * Latin is English and Cyrillic is Ukrainian, the interface's own languages.
 */

export interface DebriefLanguage {
  code: string;
  name: string;
}

const HEBREW = /[֐-׿]/g;
const CYRILLIC = /[Ѐ-ӿ]/g;
const LATIN = /[A-Za-zÀ-ɏ]/g;
const CYRILLIC_CODES = new Set(['uk', 'ru']);

const ENGLISH: DebriefLanguage = { code: 'en', name: 'English' };

const countOf = (text: string, script: RegExp): number => text.match(script)?.length ?? 0;

/** Only the letters of one script, so the function-word reader judges that part of a mixed transcript. */
const keepScript = (text: string, other: RegExp[]): string => other.reduce((rest, script) => rest.replace(script, ' '), text);

export function debriefLanguage(transcript: string): DebriefLanguage {
  const hebrew = countOf(transcript, HEBREW);
  const cyrillic = countOf(transcript, CYRILLIC);
  const latin = countOf(transcript, LATIN);
  if (hebrew === 0 && cyrillic === 0 && latin === 0) return ENGLISH;
  if (hebrew >= cyrillic && hebrew >= latin) return { code: 'he', name: 'Hebrew' };
  if (cyrillic > latin) {
    const named = textLanguage(keepScript(transcript, [HEBREW, LATIN]));
    return named && CYRILLIC_CODES.has(named.code) ? named : { code: 'uk', name: 'Ukrainian' };
  }
  const named = textLanguage(keepScript(transcript, [HEBREW, CYRILLIC]));
  return named && !CYRILLIC_CODES.has(named.code) ? named : ENGLISH;
}
