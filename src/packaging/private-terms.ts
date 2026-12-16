import { createHmac, randomBytes } from 'node:crypto';

/*
 * The person's private terms (names, an email, a phone, an employer) for the
 * package gate (ADR 1064). They are read on the person's own machine only,
 * never in CI, and are hashed under a key made for the run, so the matcher
 * holds no term in the clear and nothing about them is written anywhere.
 * Pure apart from the random key.
 *
 * A term and a text are compared as word sequences: letters and digits,
 * lower-cased after NFKC, everything else a separator. So "Dana Levi",
 * "dana.levi" and "DANA-LEVI" are one term, and an email matches as its parts.
 */

const KEY_BYTES = 32;
/** A term longer than this many words is cut: no name or address is longer, and each extra word is another pass over the text. */
const MAX_TERM_WORDS = 8;

/** A text's words, in order: what both sides are compared as. */
function wordsOf(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function digest(key: Buffer, words: readonly string[]): string {
  return createHmac('sha256', key).update(words.join(' '), 'utf8').digest('hex');
}

export interface TermMatcher {
  /** How many terms it holds: zero means the scan was not performed. */
  readonly size: number;
  /** The 1-based lines that hold a term. Never the term. */
  linesWithTerms(text: string): number[];
}

/**
 * A matcher over the terms, hashed under a fresh key. Terms of fewer than
 * three characters are dropped, as `privacy/guard.ts:parseTerms` drops them.
 */
export function termMatcher(terms: readonly string[], key: Buffer = randomBytes(KEY_BYTES)): TermMatcher {
  const hashes = new Set<string>();
  const wordCounts = new Set<number>();
  for (const term of terms) {
    const words = wordsOf(term).slice(0, MAX_TERM_WORDS);
    if (words.join('').length < 3) continue;
    hashes.add(digest(key, words));
    wordCounts.add(words.length);
  }
  const counts = [...wordCounts];
  return {
    size: hashes.size,
    linesWithTerms(text) {
      const lines: number[] = [];
      text.split('\n').forEach((line, i) => {
        const words = wordsOf(line);
        for (let start = 0; start < words.length; start++) {
          if (counts.some((n) => start + n <= words.length && hashes.has(digest(key, words.slice(start, start + n))))) {
            lines.push(i + 1);
            return;
          }
        }
      });
      return lines;
    },
  };
}
