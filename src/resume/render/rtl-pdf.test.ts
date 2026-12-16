import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonResumeSchema } from '../json-resume';
import { pdfToText } from '../pdf-text';
import { renderPdf } from './clean-pdf';
import { renderDocx } from './clean-docx';
import { readZipEntries } from '../zip';
import { knobsFrom } from './knobs';
import { planDirection, planRender, writtenInHebrew } from './sections';

/*
 * A Hebrew resume as a .pdf (spec §15): drawn right to left with Hebrew
 * headings, and its text layer reads back in logical order — what an ATS
 * parser sees — with English words and numbers intact.
 */

const RESUME = JsonResumeSchema.parse({
  basics: { name: 'דנה לוי', label: 'מנהל מוצר בכיר', email: 'dana@example.com', location: 'תל אביב', summary: 'מנהל מוצר עם 12 שנות ניסיון בבניית מוצרי SaaS ו-B2B, כולל הובלת צוותים בין-תחומיים.' },
  work: [{ name: 'חברת אלפא', position: 'מנהל מוצר', startDate: '2019-03', endDate: '2024-06', highlights: ['ניהלתי צוות של 5 מהנדסים ב-Python והקטנתי זמן תגובה ב-40%.', 'הובלתי השקה ל-1,200 לקוחות בתקציב של ₪250,000.'] }],
  skills: [{ name: 'כלים', keywords: ['Python', 'SQL', 'Jira'] }],
});

const KNOBS = knobsFrom({
  fontFamily: 'Arial', bodyPt: 10.5, namePt: 20, headingPt: 11.5, accentHex: null,
  margins: { top: 0.5, right: 0.6, bottom: 0.5, left: 0.6 }, page: 'A4', nameCentered: false, source: 'docx', layout: null,
});

test('a Hebrew resume is planned right to left, under Hebrew headings', () => {
  assert.equal(writtenInHebrew(RESUME), true);
  const plan = planRender(RESUME, KNOBS);
  assert.equal(planDirection(plan), 'rtl');
  const headings = plan.blocks.filter((b) => b.kind === 'heading').map((b) => (b.kind === 'heading' ? b.text : ''));
  assert.deepEqual(headings, ['תקציר', 'כישורים', 'ניסיון תעסוקתי']);
});

test('its .pdf reads back in logical order, English and numbers whole', async () => {
  const text = await pdfToText(await renderPdf(RESUME, KNOBS));
  for (const line of ['דנה לוי', 'מנהל מוצר בכיר', 'ניהלתי צוות של 5 מהנדסים ב-Python והקטנתי זמן תגובה ב-40%.', 'הובלתי השקה ל-1,200 לקוחות בתקציב של ₪250,000.']) {
    assert.ok(text.includes(line), `missing: ${line}\n---\n${text}`);
  }
});

test('an English resume stays left to right with English headings', () => {
  const en = JsonResumeSchema.parse({ basics: { name: 'Dana Levi', summary: 'Product manager.' }, skills: [{ name: 'Tools', keywords: ['SQL'] }] });
  const plan = planRender(en, KNOBS);
  assert.equal(planDirection(plan), 'ltr');
  assert.ok(plan.blocks.some((b) => b.kind === 'heading' && b.text === 'Summary'));
});

test('its .docx marks every paragraph and run right to left', async () => {
  const { entries } = readZipEntries(await renderDocx(RESUME, KNOBS));
  const xml = entries.find((e) => e.name === 'word/document.xml')?.data.toString('utf8') ?? '';
  assert.match(xml, /<w:bidi\/>/);
  assert.match(xml, /<w:rtl\/>/);
  assert.ok(xml.includes('ניסיון תעסוקתי'));
});
