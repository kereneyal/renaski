import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { JsonResume } from '../json-resume';
import { planDirection, planRender, type RenderPlan, type Run } from './sections';
import { BUNDLED_FAMILY, isMetricTwin, lookFor, type RenderKnobs } from './knobs';
import { t } from '../../i18n/t';
import { hasRtl, visualRuns, type Direction, type VisualRun } from './bidi';
import { readerOrder } from './reader-bidi';

/*
 * The clean single-column .pdf (ADR 0039), the twin of clean-docx.ts: the same
 * plan, the same knobs, drawn by pdfkit instead of Word.
 *
 * Two decisions worth keeping in view:
 *
 * - The font is EMBEDDED, and it is Liberation Sans (fonts/README.md) whatever
 *   the .docx names. Measured with fontkit: identical advance widths on all 95
 *   printable ASCII codepoints against Arial, and full Cyrillic coverage —
 *   which pdfkit's built-in Helvetica does not have, and a Ukrainian name
 *   would come out as tofu without it.
 * - A Hebrew resume is drawn right to left (bidi.ts): every line pdfkit
 *   draws is put in visual order first and fontkit is told not to reverse
 *   it again, and the page is mirrored — headings, bullets and the dates
 *   column sit on the other side. Liberation Sans draws Hebrew.
 * - `Producer` and `Creator` are the empty string. pdfkit's default writes its
 *   own name into both, and ADR 0038's metadata policy says a file this
 *   product writes names the candidate, not the tool. Measured after the
 *   change: `{"Producer":"","Creator":"","Title":"…","Author":"…"}`.
 */

export const PDF_MIME = 'application/pdf';

const FONT_DIR = join(__dirname, '..', 'fonts');
export const REGULAR = join(FONT_DIR, 'LiberationSans-Regular.ttf');
export const BOLD = join(FONT_DIR, 'LiberationSans-Bold.ttf');
const MUTED = '#404040';
const INK = '#000000';
const INCH = 72;
/** Wrapped bullet text lines up under the first word, not under the marker. */
const BULLET_INDENT_PT = 10;
const RULE_WIDTH = 0.6;
/** Least space between the two halves of a right-aligned line. */
const GUTTER_PT = 12;
/** A skills table's label column when the page did not say, and the space between the two columns. */
const DEFAULT_LABEL_COLUMN_PT = 110;
const PAIR_GAP_PT = 8;

/** A link or an e-mail address in a line of text. */
const LINK = /(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w-]+\.[\w.-]+|\b[\w-]+(?:\.[\w-]+)+\/\S*/i;
/** pdfkit rounds each piece it measures: a line measured to fit by less than this may still be broken again. */
const FIT_SLACK_PT = 0.5;

/**
 * A text that holds a link, broken into lines at its spaces only. pdfkit
 * breaks a line after any hyphen or slash, so "github.com/mkeller-example"
 * came out "github.com/mkeller-" / "example" and a parser read two words
 * (#585). A text with no link, or one that fits, comes back whole and is left
 * to pdfkit as before. A link longer than the whole line still has to break.
 */
export function linesKeepingLinks(text: string, width: number, widthOf: (s: string) => number): string[] {
  if (!LINK.test(text) || widthOf(text) <= width - FIT_SLACK_PT) return [text];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word;
    if (line && widthOf(longer) > width - FIT_SLACK_PT) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  return [...lines, line];
}

/**
 * pdfkit paginates for itself only when it is doing the layout. Every line and
 * bullet here is positioned by hand, so the page break is ours to make too.
 */
function fitOnPage(doc: PDFKit.PDFDocument, needed: number): void {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

/**
 * Teach this document to draw right-to-left text: each line, once pdfkit has
 * wrapped it, is drawn in visual order, and fontkit lays every run out left to
 * right instead of reversing a run that holds Hebrew.
 *
 * A reader takes the visual line back to reading order with its own bidi
 * algorithm, and pdf.js's (reader-bidi.ts) reads an en dash, a middle dot or
 * "₪" as Latin letters: "03/2019 – 06/2024" in a Hebrew resume came back
 * "06/2024 – 03/2019", and "מרץ 2016 – פברואר 2019" lost its dates (backlog
 * item 20). So a line the reader would misread is cut into pieces it reads
 * right — each one placed where the visual order puts it, written into the
 * file in reading order. A cut costs the space at its edge (a reader finds a
 * space between two pieces by position, which reading order defeats), so a
 * line is cut only where it has to be, and never one pdfkit justifies.
 */
export function drawBidi(doc: PDFKit.PDFDocument, dir: Direction): void {
  type Options = { align?: string; width?: number; lineWidth?: number; textWidth?: number; wordCount?: number };
  type Inner = {
    _fragment(text: string, x: number, y: number, options: Options): void;
    _font?: { font?: { layout: (...a: unknown[]) => unknown; ltrOnly?: true } };
  };
  const inner = doc as unknown as Inner;
  const fragment = inner._fragment.bind(doc);
  inner._fragment = (text, x, y, options) => {
    const font = inner._font?.font;
    if (font && !font.ltrOnly) {
      const layout = font.layout.bind(font);
      font.layout = (str: unknown, features: unknown) => layout(str, features, undefined, undefined, 'ltr');
      font.ltrOnly = true;
    }
    const line = String(text);
    if (!hasRtl(line) && dir !== 'rtl') return fragment(line, x, y, options);
    const logical = line.trimEnd();
    const runs = visualRuns(logical, dir === 'rtl' ? 'rtl' : undefined);
    const pieces = dir === 'rtl' && options.align !== 'justify' ? readablePieces(logical, runs) : [runs];
    if (pieces.length <= 1) return fragment(runs.map((r) => r.text).join(''), x, y, options);
    // Where pdfkit would have started the whole line, then each piece at its own offset from there.
    const width = (s: string) => doc.widthOfString(s, options as PDFKit.Mixins.TextOptions);
    let at = x;
    const total = width(runs.map((r) => r.text).join(''));
    if (options.width && options.align === 'right') at += (options.lineWidth ?? options.width) - total;
    else if (options.width && options.align === 'center') at += (options.lineWidth ?? options.width) / 2 - total / 2;
    const left = new Map<VisualRun, number>();
    for (const r of runs) {
      left.set(r, at);
      at += width(r.text);
    }
    const plain = { ...options, align: 'left', textWidth: undefined, wordCount: undefined };
    for (const piece of pieces) {
      const first = piece.reduce((a, b) => (left.get(a)! <= left.get(b)! ? a : b));
      fragment(piece.map((r) => r.text).join(''), left.get(first)!, y, plain);
    }
  };
}

/** A text as a reader compares it: brackets of any side alike (no reader mirrors them back), spacing squashed. */
const asRead = (s: string) => s.replace(/[()[\]{}«»<>]/g, '(').replace(/\s+/g, ' ').trim();

/**
 * The fewest pieces, in reading order, each a stretch of runs that sits
 * together on the page and that pdf.js reads back as the stretch of the line
 * it is. Every piece holds its runs in visual order.
 */
function readablePieces(logical: string, runs: VisualRun[]): VisualRun[][] {
  const chars = [...logical];
  const reads = (piece: VisualRun[]) => {
    const from = Math.min(...piece.map((r) => r.start));
    const to = Math.max(...piece.map((r) => r.start + [...r.text].length));
    return asRead(readerOrder(piece.map((r) => r.text).join(''))) === asRead(chars.slice(from, to).join(''));
  };
  if (reads(runs)) return [runs];
  const visualAt = new Map(runs.map((r, i) => [r, i]));
  const logicalOrder = [...runs].sort((a, b) => a.start - b.start);
  const pieces: VisualRun[][] = [];
  let piece: VisualRun[] = [];
  for (const r of logicalOrder) {
    const next = [...piece, r].sort((a, b) => visualAt.get(a)! - visualAt.get(b)!);
    const together = next.every((q, i) => i === 0 || visualAt.get(q)! === visualAt.get(next[i - 1]!)! + 1);
    if (piece.length === 0 || (together && reads(next))) piece = next;
    else {
      pieces.push(piece);
      piece = [r];
    }
  }
  if (piece.length > 0) pieces.push(piece);
  return pieces;
}

export async function renderPdf(resume: JsonResume, knobs: RenderKnobs): Promise<Buffer> {
  return drawPdf(planRender(resume, knobs), knobs);
}

/** The .pdf of a plan — the twin of clean-docx.ts's `drawDocx`. */
export async function drawPdf(plan: RenderPlan, knobs: RenderKnobs): Promise<Buffer> {
  const name = plan.header.name ?? 'Resume';
  const doc = new PDFDocument({
    size: knobs.page,
    margins: {
      top: knobs.margins.top * INCH,
      right: knobs.margins.right * INCH,
      bottom: knobs.margins.bottom * INCH,
      left: knobs.margins.left * INCH,
    },
    info: {
      Title: `${name} — Resume`,
      Author: name,
      Subject: plan.header.label ?? '',
      Producer: '',
      Creator: '',
    },
    autoFirstPage: true,
  });
  doc.registerFont('body', REGULAR);
  doc.registerFont('bold', BOLD);
  const dir = planDirection(plan);
  drawBidi(doc, dir);
  const rtl = dir === 'rtl';

  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  // A right-to-left resume is the same page in a mirror: a box [x, x + w] measured from the left margin goes to the other side.
  const mirrorX = (x: number, w: number) => (rtl ? doc.page.width - x - w : x);
  const side = <A extends string>(a: A): A => (rtl ? ((a === 'left' ? 'right' : a === 'right' ? 'left' : a) as A) : a);
  const accent = knobs.accentHex ? `#${knobs.accentHex}` : INK;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const looks = knobs.looks;
  // A run in the look its kind of line has on the user's own page, when the
  // page said (pdf-layout.ts); otherwise in ours — the .docx makes the same call.
  const setRun = (r: Run, size: number) => {
    const look = lookFor(knobs, r.role);
    // Explicit formatting from the resume plan is stronger evidence than an
    // inferred look from an old source file.  This keeps role/company emphasis
    // and the selected accent intact in the regenerated PDF.
    const bold = r.bold ?? look?.bold ?? false;
    const colour = r.accent && knobs.accentHex ? accent : look?.color ? `#${look.color}` : r.muted ? MUTED : INK;
    doc.font(bold ? 'bold' : 'body').fontSize(look?.pt ?? size).fillColor(colour);
  };
  const align = knobs.nameCentered ? 'center' : side('left');
  const bodyAlign = looks?.justify ? 'justify' : side('left');
  // A text that may hold a link, drawn a line per call so pdfkit never breaks inside one (#585).
  // pdfkit sets a call's last line flush left, so a justified paragraph that wraps a link is set flush left.
  const textKeepingLinks = (text: string, x: number, y: number | undefined, options: PDFKit.Mixins.TextOptions & { width: number }) => {
    linesKeepingLinks(text, options.width, (s) => doc.widthOfString(s)).forEach((line, i) => doc.text(line, x, i === 0 ? y : undefined, options));
  };

  if (plan.header.name) {
    setRun({ text: '', bold: true, role: 'name' }, knobs.namePt);
    doc.fontSize(knobs.namePt).text(plan.header.name, { align });
  }
  if (plan.header.label) {
    setRun({ text: '', bold: true, accent: true, role: 'label' }, looks ? knobs.bodyPt : knobs.headingPt);
    doc.text(plan.header.label, { align });
  }
  if (plan.header.contact) {
    const runs = plan.header.contactRuns;
    const total = runs.reduce((w, r) => { setRun(r, knobs.bodyPt); return w + doc.widthOfString(r.text); }, 0);
    if (looks && total <= width) {
      // In runs, so a link keeps the colour the page gave it — placed by hand:
      // pdfkit's continued text overprints itself when it is centred.
      const y = doc.y;
      let x = doc.page.margins.left + (align === 'center' ? (width - total) / 2 : 0);
      for (const r of runs) {
        setRun(r, knobs.bodyPt);
        const w = doc.widthOfString(r.text);
        doc.text(r.text, mirrorX(x, w), y, rtl ? { lineBreak: false, width: w, align: 'right' } : { lineBreak: false });
        x += w;
      }
      doc.x = doc.page.margins.left;
      doc.y = y + doc.currentLineHeight(true);
    } else {
      doc.font('body').fontSize(knobs.bodyPt).fillColor(MUTED);
      textKeepingLinks(plan.header.contact, doc.page.margins.left, undefined, { width, align });
    }
  }
  for (const line of plan.header.extra) {
    setRun({ text: '', muted: true, role: 'contact' }, knobs.bodyPt);
    textKeepingLinks(line, doc.page.margins.left, undefined, { width, align });
  }
  if (looks?.headerRule) {
    const y = doc.y + 3;
    doc.moveTo(doc.page.margins.left, y).lineTo(doc.page.width - doc.page.margins.right, y).strokeColor(accent).lineWidth(RULE_WIDTH).stroke();
    doc.y = y + 2;
  }
  const headingRule = looks ? looks.headingRule : true;
  const headingColour = lookFor(knobs, 'heading')?.color;

  // The role title, employer, narrative and accomplishments belong together.
  // Work out each role's range before drawing so a final bullet is never left
  // alone on the next PDF page when the complete role would fit there.
  const roleEnds = new Map<number, number>();
  for (let start = 0; start < plan.blocks.length; start += 1) {
    const first = plan.blocks[start];
    const isRoleStart = first?.kind === 'line' && first.left.some((r) => r.role === 'company' || r.role === 'position');
    if (!isRoleStart) continue;
    let end = start;
    while (end + 1 < plan.blocks.length && plan.blocks[end + 1]!.kind !== 'gap' && plan.blocks[end + 1]!.kind !== 'heading') end += 1;
    roleEnds.set(start, end);
    start = end;
  }
  const roleHeight = (start: number, end: number): number => {
    let height = 0;
    for (let i = start; i <= end; i += 1) {
      const item = plan.blocks[i]!;
      if (item.kind === 'line') {
        const runs = [...item.left, ...item.right];
        for (const r of runs) setRun(r, knobs.bodyPt);
        height += doc.currentLineHeight(true);
      } else if (item.kind === 'bullet') {
        setRun({ text: '', role: 'body' }, knobs.bodyPt);
        height += doc.heightOfString(item.text, { width: width - BULLET_INDENT_PT }) + 1;
      } else if (item.kind === 'paragraph') {
        setRun({ text: '', role: 'body' }, knobs.bodyPt);
        height += doc.heightOfString(item.text, { width }) + 1;
      }
    }
    return height;
  };

  for (const [index, block] of plan.blocks.entries()) {
    switch (block.kind) {
      case 'heading': {
        doc.moveDown(0.5);
        const colour = headingColour ? `#${headingColour}` : accent;
        doc.font(lookFor(knobs, 'heading')?.bold === false ? 'body' : 'bold').fontSize(knobs.headingPt).fillColor(colour);
        // A heading alone at the foot of a page is an orphan: take the rule
        // and one line of what follows with it.
        fitOnPage(doc, doc.currentLineHeight(true) * 3);
        doc.text(block.text.toUpperCase(), doc.page.margins.left, doc.y, { width, align: side('left') });
        if (headingRule) {
          const y = doc.y + 1;
          doc.moveTo(doc.page.margins.left, y).lineTo(doc.page.width - doc.page.margins.right, y)
            .strokeColor(colour).lineWidth(RULE_WIDTH).stroke();
        }
        doc.moveDown(0.3);
        doc.fillColor(INK);
        break;
      }
      case 'pair': {
        // The label right-aligned in its own column, the values wrapping in theirs, both from the same top.
        const column = looks?.labelColumnPt ?? DEFAULT_LABEL_COLUMN_PT;
        const left = doc.page.margins.left;
        setRun({ text: '', role: 'skillValues' }, knobs.bodyPt);
        fitOnPage(doc, doc.heightOfString(block.values, { width: width - column }));
        const y = doc.y;
        setRun({ text: '', bold: true, role: 'skillLabel' }, knobs.bodyPt);
        doc.text(block.label, mirrorX(left, column - PAIR_GAP_PT), y, { width: column - PAIR_GAP_PT, align: side('right') });
        const labelEnd = doc.y;
        setRun({ text: '', role: 'skillValues' }, knobs.bodyPt);
        textKeepingLinks(block.values, mirrorX(left + column, width - column), y, { width: width - column, align: side('left') });
        doc.x = left;
        doc.y = Math.max(labelEnd, doc.y);
        break;
      }
      case 'line': {
        const end = roleEnds.get(index);
        if (end !== undefined) {
          const needed = roleHeight(index, end);
          const usable = doc.page.height - doc.page.margins.top - doc.page.margins.bottom;
          if (needed <= usable) fitOnPage(doc, needed);
        }
        const measure = (runs: Run[]) =>
          runs.reduce((w, r) => { setRun(r, knobs.bodyPt); return w + doc.widthOfString(r.text); }, 0);
        const leftWidth = measure(block.left);
        const rightWidth = measure(block.right);
        // One line with the right half flush right, but ONLY when both halves
        // fit: a skills line long enough to overrun the column would otherwise
        // be drawn straight over the next heading (measured, on resume 1).
        if (leftWidth + rightWidth + GUTTER_PT <= width) {
          fitOnPage(doc, doc.currentLineHeight(true));
          const startY = doc.y;
          let x = doc.page.margins.left;
          for (const r of block.left) {
            setRun(r, knobs.bodyPt);
            const w = doc.widthOfString(r.text);
            // Mirrored, a run's trailing space belongs on its left: set flush right in its own box.
            doc.text(r.text, mirrorX(x, w), startY, rtl ? { lineBreak: false, width: w, align: 'right' } : { lineBreak: false, width });
            x += w;
          }
          if (block.right.length > 0) {
            const rightText = block.right.map((r) => r.text).join('');
            const first = block.right[0];
            if (first) setRun(first, knobs.bodyPt);
            doc.text(rightText, mirrorX(doc.page.width - doc.page.margins.right - rightWidth, rightWidth), startY, { lineBreak: false, width });
          }
          // Drawn with lineBreak:false, so the cursor has not moved on its own.
          doc.x = doc.page.margins.left;
          doc.y = startY + doc.currentLineHeight(true);
          break;
        }
        // Too wide: let pdfkit wrap it, chaining the runs so a bold label keeps
        // its weight and the right half follows the left instead of overlapping.
        const runs = [...block.left, ...block.right];
        doc.x = doc.page.margins.left;
        runs.forEach((r, i) => {
          setRun(r, knobs.bodyPt);
          doc.text(r.text, { width, align: side('left'), continued: i < runs.length - 1 });
        });
        doc.x = doc.page.margins.left;
        break;
      }
      case 'bullet': {
        setRun({ text: '', role: 'body' }, knobs.bodyPt);
        fitOnPage(doc, doc.currentLineHeight(true));
        // The hanging indent pdfkit's `indent` does not give: the marker goes
        // in the gutter and the text wraps inside its own column, both drawn
        // at the SAME y — the marker's own call moves the cursor otherwise.
        const y = doc.y;
        doc.text('•', mirrorX(doc.page.margins.left, BULLET_INDENT_PT), y, { lineBreak: false, width: BULLET_INDENT_PT, align: side('left') });
        textKeepingLinks(block.text, mirrorX(doc.page.margins.left + BULLET_INDENT_PT, width - BULLET_INDENT_PT), y, {
          width: width - BULLET_INDENT_PT,
          align: bodyAlign,
        });
        doc.x = doc.page.margins.left;
        break;
      }
      case 'paragraph':
        setRun({ text: '', role: 'body' }, knobs.bodyPt);
        textKeepingLinks(block.text, doc.page.margins.left, doc.y, { width, align: bodyAlign });
        doc.x = doc.page.margins.left;
        break;
      case 'gap':
        doc.moveDown(0.35);
        break;
    }
  }

  doc.end();
  return done;
}

/**
 * The sentence the page shows about the typeface: the PDF cannot embed the
 * user's Arial (we do not have it and could not redistribute it), so it says
 * what it did instead — and whether that is the same width or merely close.
 * A file already set in the bundled face is told so, not compared with itself.
 */
export function typefaceNote(family: string): string {
  if (family.trim().toLowerCase() === BUNDLED_FAMILY.toLowerCase()) return t('render.typeface.bundled', { family: BUNDLED_FAMILY });
  return t(isMetricTwin(family) ? 'render.typeface.same' : 'render.typeface.close', { bundled: BUNDLED_FAMILY, family });
}
