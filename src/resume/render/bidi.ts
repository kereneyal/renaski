/*
 * Right-to-left text for the clean .pdf (Hebrew resumes, spec §15). pdfkit
 * draws glyphs in the order it is given them and fontkit, seeing Hebrew,
 * reverses a whole run — English words and numbers included, so "Python"
 * came out "nohtyP" and "40%" came out "%04". The fix is to hand pdfkit each
 * line already in VISUAL order and tell fontkit not to reorder (clean-pdf.ts).
 *
 * This is the part of the Unicode Bidirectional Algorithm (UAX #9) a resume
 * line needs: strong Hebrew and Latin letters, European numbers with their
 * signs, separators and currency, neutrals, and mirrored brackets; no
 * explicit embeddings or isolates, which a resume does not carry. Pure.
 */

type BidiClass = 'L' | 'R' | 'EN' | 'ES' | 'ET' | 'CS' | 'WS' | 'ON';
export type Direction = 'ltr' | 'rtl';

const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LETTER = /[\p{L}\p{M}]/u;

function classOf(ch: string): BidiClass {
  if (RTL_LETTER.test(ch)) return 'R';
  if (ch >= '0' && ch <= '9') return 'EN';
  if (ch === '+' || ch === '-') return 'ES';
  if ('#$%°₪€£¥¢‰'.includes(ch)) return 'ET';
  if (',.:/ '.includes(ch)) return 'CS';
  if (/\s/.test(ch)) return 'WS';
  if (LETTER.test(ch)) return 'L';
  return 'ON';
}

/** Whether a text holds any right-to-left letter — the only case that needs reordering. */
export function hasRtl(text: string): boolean {
  return RTL_LETTER.test(text);
}

/** The direction of a paragraph: its first strong letter's (UAX #9 P2–P3), or `fallback` when it has none. */
export function paragraphDirection(text: string, fallback: Direction = 'ltr'): Direction {
  for (const ch of text) {
    const c = classOf(ch);
    if (c === 'R') return 'rtl';
    if (c === 'L') return 'ltr';
  }
  return fallback;
}

const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };

/** The embedding level of each character of one line (W1–W7, N1–N2, I1–I2, L1). */
function levels(chars: string[], base: Direction): number[] {
  const baseLevel = base === 'rtl' ? 1 : 0;
  const baseStrong: BidiClass = base === 'rtl' ? 'R' : 'L';
  const t = chars.map(classOf);
  const n = t.length;
  // W4: one separator between two numbers joins them ("1,000", "3.5", "10-12").
  for (let i = 1; i < n - 1; i++) {
    if (t[i - 1] === 'EN' && t[i + 1] === 'EN' && (t[i] === 'ES' || t[i] === 'CS')) t[i] = 'EN';
  }
  // W5: currency and percent signs next to a number belong to it.
  for (let i = 0; i < n; i++) {
    if (t[i] !== 'ET') continue;
    let j = i;
    while (j < n && t[j] === 'ET') j++;
    if ((i > 0 && t[i - 1] === 'EN') || (j < n && t[j] === 'EN')) for (let k = i; k < j; k++) t[k] = 'EN';
    i = j - 1;
  }
  // W6: what is left of the separators is neutral.
  for (let i = 0; i < n; i++) if (t[i] === 'ES' || t[i] === 'ET' || t[i] === 'CS') t[i] = 'ON';
  // W7: a number after Latin text is Latin.
  let strong: BidiClass = baseStrong;
  for (let i = 0; i < n; i++) {
    if (t[i] === 'L' || t[i] === 'R') strong = t[i]!;
    else if (t[i] === 'EN' && strong === 'L') t[i] = 'L';
  }
  // N1–N2: neutrals between two of one direction take it (a number counts as right-to-left); the rest take the paragraph's.
  const dirOf = (c: BidiClass): 'L' | 'R' | null => (c === 'L' ? 'L' : c === 'R' || c === 'EN' ? 'R' : null);
  for (let i = 0; i < n; i++) {
    if (dirOf(t[i]!)) continue;
    let j = i;
    while (j < n && !dirOf(t[j]!)) j++;
    const before = i > 0 ? dirOf(t[i - 1]!)! : baseStrong;
    const after = j < n ? dirOf(t[j]!)! : baseStrong;
    const resolved: BidiClass = before === after ? before : baseStrong;
    for (let k = i; k < j; k++) t[k] = resolved;
    i = j - 1;
  }
  // I1–I2.
  const out = t.map((c) => {
    if (baseLevel === 0) return c === 'R' ? 1 : c === 'EN' ? 2 : 0;
    return c === 'R' ? 1 : 2;
  });
  // L1: spaces at the end of a line sit at the paragraph's level.
  for (let i = n - 1; i >= 0 && /\s/.test(chars[i]!); i--) out[i] = baseLevel;
  return out;
}

/**
 * One line (already wrapped) in the order its characters are drawn, left to
 * right (L2), brackets mirrored where they read right to left (L4). A line
 * with no right-to-left letter comes back as it was.
 */
export function visualOrder(line: string, base: Direction = paragraphDirection(line)): string {
  if (!hasRtl(line) && base === 'ltr') return line;
  return visualRuns(line, base).map((r) => r.text).join('');
}

/** One piece of a line drawn in a single direction: its characters as drawn, and where it starts in the logical line. */
export interface VisualRun {
  text: string;
  start: number;
}

/**
 * The line in visual order, cut where the direction changes: each run is a
 * stretch of the logical line drawn in one direction. A writer that places
 * the runs where `visualOrder` puts them but WRITES them in logical order
 * (`start`) gives a parser the text in reading order — a date range in a
 * Hebrew resume read "06/2024 – 03/2019" otherwise.
 */
export function visualRuns(line: string, base: Direction = paragraphDirection(line)): VisualRun[] {
  const chars = [...line];
  if (chars.length === 0) return [];
  const lv = levels(chars, base);
  const order = chars.map((_, i) => i);
  const max = Math.max(...lv, 0);
  // L2 reverses down to the lowest odd level: a line all at level 2 (English in a Hebrew resume) is not reversed at all.
  const lowestOdd = Math.min(...lv) | 1;
  for (let level = max; level >= lowestOdd; level--) {
    for (let i = 0; i < order.length; i++) {
      if (lv[order[i]!]! < level) continue;
      let j = i;
      while (j < order.length && lv[order[j]!]! >= level) j++;
      order.splice(i, j - i, ...order.slice(i, j).reverse());
      i = j;
    }
  }
  const drawn = (i: number) => (lv[i]! % 2 === 1 ? (MIRROR[chars[i]!] ?? chars[i]!) : chars[i]!);
  const runs: VisualRun[] = [];
  let from = 0;
  for (let k = 1; k <= order.length; k++) {
    const step = k < order.length ? order[k]! - order[k - 1]! : 0;
    const sameRun = k < order.length && lv[order[k]!] === lv[order[from]!] && step === (lv[order[from]!]! % 2 === 1 ? -1 : 1);
    if (sameRun) continue;
    const slice = order.slice(from, k);
    runs.push({ text: slice.map(drawn).join(''), start: Math.min(...slice) });
    from = k;
  }
  return runs;
}
