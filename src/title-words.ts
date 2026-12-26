/*
 * Whole-word matching of a keyword inside a title (moved from filter.ts, which
 * re-exports `titleHasKeyword`). Pure. One implementation for the base
 * filter's lists, the deal breakers and the job-title catalog's gate.
 */

/**
 * A title keyword matches whole words, not any run of characters inside one.
 *
 * `title.includes(k)` was wrong in both directions, and the two corpora on
 * this machine (941 distinct stored titles) say by how much:
 *
 * - On the EXCLUDE list it loses jobs silently. Of the 13 titles holding
 *   "java", only 6 are Java; excluding "java" also dropped 7 JavaScript
 *   roles. "intern" reads "International" the same way.
 * - On the required / role gate it was merely generous, and a generous gate
 *   only buys a classifier call. Still, 35 of the 50 titles holding "go" were
 *   Chicago, Google, Government and Category.
 *
 * So the rule is one rule for all three lists: the keyword must start and end
 * on a word boundary. Two exceptions, both measured rather than assumed:
 *
 * - A boundary is demanded only where the keyword's OWN edge is a letter or
 *   a digit. "c++", "c#" and "node.js" would never match if a non-word
 *   character were required after a "+" or a "#", and ".net" has to be free
 *   to sit inside "ASP.NET".
 * - A short list of suffixes may follow, because plain boundaries dropped six
 *   real matches on the corpus and nothing else: "go" no longer found five
 *   Golang roles and "team lead" no longer found "Team Leader". "ing" came
 *   from a wider keyword list than the live profile's: "engineer" lost 33
 *   titles such as "Head of Engineering". Five of the six below fire on
 *   stored titles; "ers" rides along with "er", being its plural. A suffix
 *   nothing needed ("es", "ship", a version digit as in "PHP8") is not here
 *   — a tolerance that was never measured is a guess about which words a
 *   user will type.
 *
 * And one spelling rule (#528): a hyphen, a space, a dot or nothing between
 * the parts of a word are the same word, so "back-end", "back end" and
 * "backend" meet, as do "node.js", "node js" and "nodejs". The setup's own
 * suggestions ("backend, full-stack") turned away 17 of 406 titles that only
 * spelled them another way. The parts are joined on both sides and the
 * boundaries still read off the title as written, so "ASP.NET" keeps ".net".
 */
const KEYWORD_SUFFIXES = [
  's', // 40 hits: "sale" → "Sales"
  'er', // 7 hits: "team lead" → "Team Leader"
  'ers', // the plural of the above
  'js', // 2 hits: "vue" → "VueJS", "node" → "NodeJS"
  'lang', // 10 hits: "go" → "Golang"
  'ing', // 33 hits: "engineer" → "Engineering Manager"
] as const;

export function titleHasKeyword(title: string, keyword: string): boolean {
  return keywordSpan(title, keyword) !== null;
}

/** How a keyword is read: which suffixes may follow it (the default is `KEYWORD_SUFFIXES`). */
export interface KeywordOptions {
  suffixes?: readonly string[];
}

/** Only a plural may follow: how a catalog title is read, so "Engineer" never reads "Engineering" (job-titles/gate.ts). */
export const PLURAL_ONLY: readonly string[] = ['s'];

/**
 * Where the keyword stands in the title, as `[start, end)` over the title as
 * written, or null. The one matcher behind `titleHasKeyword`: the catalog's
 * title gate asks it for the span, to read what stands around a match.
 */
export function keywordSpan(title: string, keyword: string, options: KeywordOptions = {}): [number, number] | null {
  const k = keyword.toLowerCase();
  if (k.length === 0) return null;
  const suffixes = options.suffixes ?? KEYWORD_SUFFIXES;
  const direct = boundedRun(title, k, title, null, suffixes);
  if (direct) return direct;
  const joined = joinParts(title);
  return boundedRun(joined.text, joinParts(k).text, title, joined.at, suffixes);
}

/**
 * The keyword inside `haystack` on word boundaries. `at` maps each character
 * of a joined haystack back to the title, where the boundaries are read.
 */
function boundedRun(
  haystack: string,
  k: string,
  title: string,
  at: readonly number[] | null,
  suffixes: readonly string[],
): [number, number] | null {
  if (k.length === 0) return null;
  const boundedLeft = isWordChar(k[0]);
  const boundedRight = isWordChar(k[k.length - 1]);
  let i = haystack.indexOf(k);
  while (i >= 0) {
    const start = at ? at[i]! : i;
    const end = at ? at[i + k.length - 1]! + 1 : i + k.length;
    const before = start > 0 ? title[start - 1] : undefined;
    const rest = title.slice(end);
    if (
      (!boundedLeft || !isWordChar(before)) &&
      (!boundedRight || !isWordChar(rest[0]) || endsOnSuffix(rest, suffixes))
    ) {
      return [start, end];
    }
    i = haystack.indexOf(k, i + 1);
  }
  return null;
}

/** Hyphens (the Unicode ones too), spaces and dots between two parts of a word: "back-end", "node js". */
const PART_SEPARATOR = /[\s.\-\u2010\u2011]/u;

/** The text with every run of separators between two word characters taken out, and where each kept character stood. */
function joinParts(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (PART_SEPARATOR.test(text[i]!) && isWordChar(text[i - 1])) {
      let next = i;
      while (next < text.length && PART_SEPARATOR.test(text[next]!)) next++;
      if (isWordChar(text[next])) {
        i = next - 1;
        continue;
      }
    }
    out += text[i];
    at.push(i);
  }
  return { text: out, at };
}

/** One allowed suffix, itself ending on a boundary: "golang" yes, "google" no. */
function endsOnSuffix(rest: string, suffixes: readonly string[]): boolean {
  return suffixes.some(
    (s) => rest.startsWith(s) && !isWordChar(rest[s.length]),
  );
}

/** Letters and digits of any script: "Angular" and "Розробник" bound alike. */
function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR.test(ch);
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

