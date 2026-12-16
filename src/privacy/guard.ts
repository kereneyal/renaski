/*
 * The privacy guard (pure): finds words from a private list in text. The list is the person's own, kept
 * outside Git: this module never holds a name, never prints one, and says
 * where a match is by file and line only.
 */

export interface GuardFinding {
  /** The position of the term in the list (1-based), never the term itself. */
  termNumber: number;
  line: number;
}

/** One term per line or comma: blanks and `#` comments are ignored, a term needs at least three characters. */
export function parseTerms(source: string): string[] {
  const terms = source
    .split(/[\n,]/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !t.startsWith('#'));
  return [...new Set(terms)];
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where a text mentions a term as a whole word, case-insensitively. */
export function scanText(text: string, terms: readonly string[]): GuardFinding[] {
  const matchers = terms.map((t) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(t)}(?![\\p{L}\\p{N}])`, 'iu'));
  const out: GuardFinding[] = [];
  text.split('\n').forEach((lineText, i) => {
    matchers.forEach((re, k) => {
      if (re.test(lineText)) out.push({ termNumber: k + 1, line: i + 1 });
    });
  });
  return out;
}

export type GuardResult =
  | { status: 'not-performed'; reason: string }
  | { status: 'clean'; files: number }
  | { status: 'found'; files: number; findings: { file: string; termNumber: number; line: number }[] };

/** The scan of a set of files. With no terms it says it was not performed: it never reports a clean result it did not earn. */
export function scanFiles(files: readonly { file: string; text: string }[], terms: readonly string[]): GuardResult {
  if (terms.length === 0) return { status: 'not-performed', reason: 'no private terms are configured' };
  const findings = files.flatMap(({ file, text }) => scanText(text, terms).map((f) => ({ file, ...f })));
  return findings.length === 0 ? { status: 'clean', files: files.length } : { status: 'found', files: files.length, findings };
}

/** What the person is told: file and line, the term's number in their list, nothing else. */
export function describeResult(result: GuardResult): string {
  if (result.status === 'not-performed') return `Privacy scan NOT performed: ${result.reason}. Set PRIVACY_GUARD_TERMS or create .privacy-terms.`;
  if (result.status === 'clean') return `Privacy scan found nothing in ${result.files} files.`;
  return [`Privacy scan found ${result.findings.length} match(es) in ${result.files} files:`, ...result.findings.map((f) => `  ${f.file}:${f.line} (term #${f.termNumber})`)].join('\n');
}
