/*
 * How a text sits in a page (pure). `dir="auto"` reads the first strong
 * character, so a Hebrew sentence that opens with a company name ("Northwind
 * נבחרה…") was laid out left to right. A language that is known gets its
 * direction; Latin runs inside Hebrew are isolated so their punctuation and
 * numbers do not jump to the wrong side.
 */
export function textDir(lang: string): 'rtl' | 'auto' {
  return lang === 'he' || lang === 'ar' ? 'rtl' : 'auto';
}

export interface BidiRun {
  text: string;
  /** A run of Latin words (a name, a product, a term) to isolate in a right-to-left text. */
  latin: boolean;
}

const WORD = "[A-Za-z][A-Za-z0-9]*(?:[&./+#'-][A-Za-z0-9]+)*[+#]*";
/** A Latin name or term: letters and digits, with `.`, `/`, `&`, `-` or `'` only between them (Node.js, CI/CD, C++), so a full stop after it stays out. */
const LATIN_RUN = new RegExp(`${WORD}(?: +${WORD})*`, 'g');

export function bidiRuns(text: string, lang: string): BidiRun[] {
  if (textDir(lang) !== 'rtl') return [{ text, latin: false }];
  const out: BidiRun[] = [];
  let at = 0;
  for (const m of text.matchAll(LATIN_RUN)) {
    if (m.index! > at) out.push({ text: text.slice(at, m.index), latin: false });
    out.push({ text: m[0], latin: true });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), latin: false });
  return out;
}
