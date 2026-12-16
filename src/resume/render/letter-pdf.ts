import PDFDocument from 'pdfkit';
import type { LetterHead, Paper } from '../letter-head';
import { buildLetterPdf } from '../pdf-write';
import { paragraphDirection } from './bidi';
import { BOLD, REGULAR, drawBidi } from './clean-pdf';

/*
 * A cover letter as a .pdf whatever its alphabet (backlog item 20). The
 * dependency-free writer (pdf-write.ts) sets Helvetica in WinAnsi, which has
 * no Hebrew and no Cyrillic: a Hebrew name in the letter's head, or a letter
 * the person rewrote in Hebrew, came out as a row of "?". A letter WinAnsi
 * covers keeps that writer; any other is set in the bundled Liberation Sans,
 * right to left when its first strong letter is Hebrew, through the same bidi
 * path as the clean resume (clean-pdf.ts:drawBidi).
 */

const PAGE: Record<Paper, 'A4' | 'LETTER'> = { a4: 'A4', letter: 'LETTER' };
const MARGIN_PT = 72;
const FONT_PT = 11;
/** The gap a blank line of the letter leaves, in lines. */
const BLANK_LINES = 0.6;

/** Whether every character is one WinAnsi Helvetica draws (pdf-write.ts:pdfEscape's set). */
export function winAnsiCovers(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n' || ch === '\r' || ch === '\t') continue;
    if ((code >= 32 && code < 127) || (code >= 160 && code <= 255)) continue;
    return false;
  }
  return true;
}

export async function letterPdf(text: string, opts: { paper?: Paper; head?: LetterHead } = {}): Promise<Buffer> {
  const head = opts.head;
  const all = [head?.name ?? '', head?.contact ?? '', head?.date ?? '', text].join('\n');
  if (winAnsiCovers(all)) return buildLetterPdf(text, opts);
  return drawUnicodeLetter(text, opts.paper ?? 'letter', head);
}

async function drawUnicodeLetter(text: string, paper: Paper, head: LetterHead | undefined): Promise<Buffer> {
  const doc = new PDFDocument({
    size: PAGE[paper],
    margins: { top: MARGIN_PT, right: MARGIN_PT, bottom: MARGIN_PT, left: MARGIN_PT },
    info: { Title: 'Cover letter', Author: head?.name ?? '', Producer: '', Creator: '' },
  });
  doc.registerFont('body', REGULAR);
  doc.registerFont('bold', BOLD);
  const dir = paragraphDirection(text);
  drawBidi(doc, dir);
  const align = dir === 'rtl' ? 'right' : 'left';
  const width = doc.page.width - 2 * MARGIN_PT;

  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const line = (s: string, bold = false) => {
    if (s.trim().length === 0) {
      doc.moveDown(BLANK_LINES);
      return;
    }
    doc.font(bold ? 'bold' : 'body').fontSize(FONT_PT).text(s.trim(), MARGIN_PT, doc.y, { width, align });
  };
  if (head) {
    if (head.name) line(head.name, true);
    if (head.contact) line(head.contact);
    if (head.name || head.contact) line('');
    line(head.date);
    line('');
  }
  for (const l of text.replace(/\r\n/g, '\n').split('\n')) line(l);
  doc.end();
  return done;
}
