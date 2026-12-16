/*
 * How a PDF reader built on pdf.js — the reader this product extracts resumes
 * with (pdf-text.ts, unpdf), and the one most web tools use — puts one text
 * item of a right-to-left line back into reading order. Its algorithm is a
 * simplified UAX #9: every character above U+00FF that is not Hebrew or
 * Arabic counts as a Latin letter (so an en dash, a middle dot or "₪" is
 * strong left-to-right), and a line whose right-to-left letters are under 30 %
 * of it is read left to right. The writer (clean-pdf.ts:drawBidi) asks this
 * module whether a piece of a line will read back as written before choosing
 * how to cut it (backlog item 20). A port, pure; held to the real reader by
 * document-roundtrip.test.ts.
 */

type ReaderClass = 'L' | 'R' | 'AL' | 'AN' | 'EN' | 'ES' | 'ET' | 'CS' | 'NSM' | 'BN' | 'B' | 'S' | 'WS' | 'ON';

/** pdf.js's classes for U+0000–U+00FF, as ranges. */
const LATIN1: readonly [number, number, ReaderClass][] = [
  [0, 8, 'BN'],
  [9, 9, 'S'],
  [10, 10, 'B'],
  [11, 11, 'S'],
  [12, 12, 'WS'],
  [13, 13, 'B'],
  [14, 27, 'BN'],
  [28, 30, 'B'],
  [31, 31, 'S'],
  [32, 32, 'WS'],
  [33, 34, 'ON'],
  [35, 37, 'ET'],
  [38, 42, 'ON'],
  [43, 43, 'ES'],
  [44, 44, 'CS'],
  [45, 45, 'ES'],
  [46, 47, 'CS'],
  [48, 57, 'EN'],
  [58, 58, 'CS'],
  [59, 64, 'ON'],
  [65, 90, 'L'],
  [91, 96, 'ON'],
  [97, 122, 'L'],
  [123, 126, 'ON'],
  [127, 132, 'BN'],
  [133, 133, 'B'],
  [134, 159, 'BN'],
  [160, 160, 'CS'],
  [161, 161, 'ON'],
  [162, 165, 'ET'],
  [166, 169, 'ON'],
  [170, 170, 'L'],
  [171, 172, 'ON'],
  [173, 173, 'BN'],
  [174, 175, 'ON'],
  [176, 177, 'ET'],
  [178, 179, 'EN'],
  [180, 180, 'ON'],
  [181, 181, 'L'],
  [182, 184, 'ON'],
  [185, 185, 'EN'],
  [186, 186, 'L'],
  [187, 191, 'ON'],
  [192, 214, 'L'],
  [215, 215, 'ON'],
  [216, 246, 'L'],
  [247, 247, 'ON'],
  [248, 255, 'L']
];

const latin1 = new Array<ReaderClass>(256);
for (const [from, to, cls] of LATIN1) latin1.fill(cls, from, to + 1);

function classOf(code: number): ReaderClass {
  if (code <= 255) return latin1[code]!;
  if (code >= 0x590 && code <= 0x5f4) return 'R';
  if ((code >= 0x600 && code <= 0x8ac) || (code >= 0xfb50 && code <= 0xfdff) || (code >= 0xfe70 && code <= 0xfeff)) return 'AL';
  return 'L';
}

/** pdf.js leaves too few right-to-left letters, in a text longer than this, alone. */
const RTL_SHARE = 0.3;
const SHORT_TEXT = 4;

/** The text pdf.js reports for one item whose characters were drawn in `drawn` order. */
export function readerOrder(drawn: string): string {
  const chars = drawn.split('');
  const n = chars.length;
  const t = chars.map((c) => classOf(c.charCodeAt(0)));
  const rtl = t.filter((c) => c === 'R' || c === 'AL' || c === 'AN').length;
  if (n === 0 || rtl === 0) return drawn;
  const start = rtl / n < RTL_SHARE && n > SHORT_TEXT ? 0 : 1;
  const e: ReaderClass = start % 2 === 1 ? 'R' : 'L';
  const lv = new Array<number>(n).fill(start);
  let last: ReaderClass = e;
  for (let i = 0; i < n; i++) if (t[i] === 'NSM') t[i] = last; else last = t[i]!;
  last = e;
  for (let i = 0; i < n; i++) {
    const c = t[i]!;
    if (c === 'EN') t[i] = last === 'AL' ? 'AN' : 'EN';
    else if (c === 'R' || c === 'L' || c === 'AL') last = c;
  }
  for (let i = 0; i < n; i++) if (t[i] === 'AL') t[i] = 'R';
  for (let i = 1; i < n - 1; i++) {
    if (t[i] === 'ES' && t[i - 1] === 'EN' && t[i + 1] === 'EN') t[i] = 'EN';
    if (t[i] === 'CS' && (t[i - 1] === 'EN' || t[i - 1] === 'AN') && t[i + 1] === t[i - 1]) t[i] = t[i - 1]!;
  }
  for (let i = 0; i < n; i++) {
    if (t[i] !== 'EN') continue;
    for (let j = i - 1; j >= 0 && t[j] === 'ET'; j--) t[j] = 'EN';
    for (let j = i + 1; j < n && t[j] === 'ET'; j++) t[j] = 'EN';
  }
  for (let i = 0; i < n; i++) if (t[i] === 'WS' || t[i] === 'ES' || t[i] === 'ET' || t[i] === 'CS') t[i] = 'ON';
  last = e;
  for (let i = 0; i < n; i++) {
    const c = t[i]!;
    if (c === 'EN') t[i] = last === 'L' ? 'L' : 'EN';
    else if (c === 'R' || c === 'L') last = c;
  }
  for (let i = 0; i < n; i++) {
    if (t[i] !== 'ON') continue;
    let end = i + 1;
    while (end < n && t[end] === 'ON') end++;
    let before: ReaderClass = e;
    for (let j = i - 1; j >= 0; j--) {
      const c = t[j]!;
      if (c === 'L') { before = 'L'; break; }
      if (c === 'R' || c === 'EN' || c === 'AN') { before = 'R'; break; }
    }
    let after: ReaderClass = e;
    for (let j = end; j < n; j++) {
      const c = t[j]!;
      if (c === 'L') { after = 'L'; break; }
      if (c === 'R' || c === 'EN' || c === 'AN') { after = 'R'; break; }
    }
    if (before === after) t.fill(before, i, end);
    i = end - 1;
  }
  for (let i = 0; i < n; i++) if (t[i] === 'ON') t[i] = e;
  for (let i = 0; i < n; i++) {
    const c = t[i]!;
    if (lv[i]! % 2 === 0) {
      if (c === 'R') lv[i]! += 1;
      else if (c === 'AN' || c === 'EN') lv[i]! += 2;
    } else if (c === 'L' || c === 'AN' || c === 'EN') lv[i]! += 1;
  }
  let high = -1;
  let lowOdd = 99;
  for (const l of lv) {
    if (l > high) high = l;
    if (l < lowOdd && l % 2 === 1) lowOdd = l;
  }
  for (let level = high; level >= lowOdd; level--) {
    let from = -1;
    for (let i = 0; i < n; i++) {
      if (lv[i]! < level) {
        if (from >= 0) {
          reverse(chars, from, i);
          from = -1;
        }
      } else if (from < 0) from = i;
    }
    if (from >= 0) reverse(chars, from, n);
  }
  return chars.filter((c) => c !== '<' && c !== '>').join('');
}

function reverse(a: string[], from: number, to: number): void {
  for (let i = from, j = to - 1; i < j; i++, j--) [a[i], a[j]] = [a[j]!, a[i]!];
}
