import { test } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { getDocumentProxy } from 'unpdf';
import { JsonResumeSchema, type JsonResume } from './json-resume';
import { docxToText } from './docx-text';
import { pdfToText } from './pdf-text';
import { extractResumeText } from './resume-text';
import { buildLetterDocx } from './docx-write';
import { buildZip } from './zip-write';
import { readZipEntry } from './zip';
import { renderDocx } from './render/clean-docx';
import { REGULAR, renderPdf } from './render/clean-pdf';
import { visualOrder } from './render/bidi';
import { readerOrder } from './render/reader-bidi';
import { letterPdf, winAnsiCovers } from './render/letter-pdf';
import { knobsFrom } from './render/knobs';
import { planRender, planToText } from './render/sections';
import { addedNumbers, factsIn, lostFacts, resumeFacts, type Fact } from './fidelity';

/*
 * Backlog item 20 (spec §15): every document the product writes, read back
 * by the product's own readers — the same readers an ATS-like parser stands
 * for — must still carry every name, number, date, address and link it was
 * given, in reading order. Hebrew, Hebrew with English inside it, English
 * and Ukrainian; the clean resume as .docx and .pdf, the letter as both, and
 * a .docx written the way Word writes Hebrew (runs cut mid-word, the number
 * in a run of its own).
 */

const KNOBS = knobsFrom({
  fontFamily: 'Arial', bodyPt: 10.5, namePt: 20, headingPt: 11.5, accentHex: null,
  margins: { top: 0.5, right: 0.6, bottom: 0.5, left: 0.6 }, page: 'A4', nameCentered: false, source: 'docx', layout: null,
});

const HEBREW: JsonResume = JsonResumeSchema.parse({
  basics: {
    name: 'דנה לוי',
    label: 'מנהל מוצר בכיר',
    email: 'dana.levi@example.com',
    phone: '+972 54-123-4567',
    url: 'linkedin.com/in/dana-levi',
    location: 'תל אביב',
    summary: 'מנהל מוצר עם 12 שנות ניסיון במוצרי SaaS ו-B2B, מתוכן 5 שנים בהובלת צוותים.',
  },
  work: [
    {
      name: 'חברת אלפא בע"מ',
      position: 'מנהל מוצר',
      startDate: '03/2019',
      endDate: '06/2024',
      highlights: [
        'ניהלתי צוות של 5 מהנדסים ב-Python והקטנתי את זמן התגובה ב-40%.',
        'הובלתי השקה ל-1,200 לקוחות בתקציב של ₪250,000 (במקום ₪400,000).',
        'שיפרתי את שיעור ההמרה מ-2.5% ל-3.8% תוך 6 חודשים.',
      ],
    },
    {
      name: 'Monday.com',
      position: 'Product Analyst',
      startDate: 'מרץ 2016',
      endDate: 'פברואר 2019',
      highlights: ['בניתי דשבורד ב-SQL ו-Looker ששימש 300 משתמשים.'],
    },
  ],
  education: [{ institution: 'אוניברסיטת תל אביב', area: 'כלכלה', studyType: 'B.A.', startDate: '2012', endDate: '2015' }],
  skills: [{ name: 'כלים', keywords: ['Python', 'SQL', 'Jira', 'Looker'] }],
  languages: [{ language: 'עברית', fluency: 'שפת אם' }, { language: 'אנגלית', fluency: 'גבוהה' }],
});

const ENGLISH: JsonResume = JsonResumeSchema.parse({
  basics: { name: 'Dana Levi', label: 'Senior Data Engineer', email: 'dana.levi@example.com', phone: '+1 (612) 555-0144', url: 'github.com/danalevi', summary: 'Data engineer with 9 years of experience.' },
  work: [{ name: 'Acme Corp.', position: 'Senior Data Engineer', startDate: 'Jan 2020', endDate: 'Present', highlights: ['Cut pipeline cost by 35% ($120,000 a year) across 14 services.', 'Moved 2.4M daily events to Kafka.'] }],
  education: [{ institution: 'Technion', area: 'Computer Science', studyType: 'B.Sc.', endDate: '2015' }],
  skills: [{ name: 'Data', keywords: ['Python', 'Kafka', 'dbt'] }],
});

const UKRAINIAN: JsonResume = JsonResumeSchema.parse({
  basics: { name: 'Тарін Велмо', label: 'Senior Software Engineer', email: 'velmo.tarin@example.com', phone: '+380 67 123 4567', summary: 'Інженер з 8 роками досвіду.' },
  work: [{ name: 'ТОВ «Альфа»', position: 'Senior Software Engineer', startDate: '2019-03', endDate: '2024-06', highlights: ['Скоротив час відповіді на 40% для 1 200 клієнтів.'] }],
  skills: [{ name: 'Мови', keywords: ['PHP', 'Go'] }],
});

const CORPUS: [string, JsonResume][] = [['Hebrew', HEBREW], ['English', ENGLISH], ['Ukrainian', UKRAINIAN]];

function assertKept(facts: readonly Fact[], readBack: string, what: string) {
  const lost = lostFacts(facts, readBack);
  assert.deepEqual(lost, [], `${what} lost ${lost.map((f) => `${f.kind} "${f.text}"`).join(', ')}\n---\n${readBack}`);
}

for (const [language, resume] of CORPUS) {
  test(`a ${language} resume's .docx reads back with every name, number and date`, async () => {
    const readBack = docxToText(await renderDocx(resume, KNOBS));
    assertKept(resumeFacts(resume), readBack, '.docx');
    assert.deepEqual(addedNumbers(planToText(planRender(resume, KNOBS)), readBack), []);
  });

  test(`a ${language} resume's .pdf reads back with every name, number and date, none turned around`, async () => {
    const readBack = await pdfToText(await renderPdf(resume, KNOBS));
    assertKept(resumeFacts(resume), readBack, '.pdf');
    assert.deepEqual(addedNumbers(planToText(planRender(resume, KNOBS)), readBack), []);
  });
}

test('the Hebrew resume reads in logical order: the name first, a range from its start, a bullet whole', async () => {
  const readBack = await pdfToText(await renderPdf(HEBREW, KNOBS));
  assert.ok(readBack.trimStart().startsWith('דנה לוי'), readBack.slice(0, 80));
  assert.ok(readBack.indexOf('03/2019') < readBack.indexOf('06/2024'), readBack);
  assert.ok(readBack.indexOf('מרץ 2016') < readBack.indexOf('פברואר 2019'), readBack);
  assert.ok(readBack.indexOf('תל אביב') < readBack.indexOf('dana.levi@example.com'), 'the place before the address, as written');
  assert.ok(readBack.includes('ניהלתי צוות של 5 מהנדסים ב-Python והקטנתי את זמן התגובה ב-40%.'), readBack);
  // A bracket read back from a right-to-left line faces the other way: no reader mirrors it back. What it holds is kept.
  assert.ok(/הובלתי השקה ל-1,200 לקוחות בתקציב של ₪250,000 [()]במקום ₪400,000[()]\./.test(readBack), readBack);
});

/* ---------- the cover letter ---------- */

const HEBREW_LETTER = [
  'שלום לצוות של חברת בטא,',
  '',
  'אני מנהל מוצר עם 12 שנות ניסיון. בחברת אלפא בע"מ הובלתי השקה ל-1,200 לקוחות, והקטנתי את זמן התגובה ב-40% עם צוות של 5 מהנדסים ב-Python.',
  '',
  'אשמח לשוחח על התפקיד. אפשר להשיג אותי ב-dana.levi@example.com או ב-+972 54-123-4567.',
  '',
  'בברכה,',
  'דנה לוי',
].join('\n');
const HEAD = { name: 'דנה לוי', contact: 'תל אביב · dana.levi@example.com · +972 54-123-4567', date: '22 October 2026' };
const ENGLISH_LETTER =
  'Dear Acme team,\n\nI am a data engineer with 9 years of experience. At Acme Corp. I cut pipeline cost by 35% ($120,000 a year) across 14 services, and moved 2.4M daily events to Kafka.\n\nI would be glad to talk about the role and what the first 90 days could look like.\n\nBest,\nDana Levi';

const letterFacts = (text: string, names: string[]): Fact[] => [...names.map((n): Fact => ({ kind: 'name', text: n })), ...factsIn(text)];

test('a Hebrew letter is not a WinAnsi letter, an English one is', () => {
  assert.equal(winAnsiCovers(HEBREW_LETTER), false);
  assert.equal(winAnsiCovers(ENGLISH_LETTER), true);
  assert.equal(winAnsiCovers('Zoë Müller, café'), true);
});

test("a Hebrew letter's .pdf reads back with its names and numbers, and no question marks", async () => {
  const readBack = await pdfToText(await letterPdf(HEBREW_LETTER, { paper: 'a4', head: HEAD }));
  assertKept(letterFacts(HEBREW_LETTER, ['דנה לוי', 'חברת אלפא בע"מ', 'תל אביב']), readBack, 'letter .pdf');
  assert.deepEqual(addedNumbers([HEBREW_LETTER, HEAD.contact, HEAD.date].join('\n'), readBack), []);
  assert.ok(!readBack.includes('??'), readBack);
});

test("an English letter with a Hebrew sender keeps the sender's name in the .pdf", async () => {
  const readBack = await pdfToText(await letterPdf(ENGLISH_LETTER, { paper: 'letter', head: HEAD }));
  assertKept(letterFacts(ENGLISH_LETTER, ['דנה לוי', 'Acme Corp.']), readBack, 'letter .pdf');
});

test("an English letter's .pdf is still the WinAnsi file", async () => {
  const bytes = await letterPdf(ENGLISH_LETTER, { paper: 'letter' });
  assert.match(bytes.toString('latin1'), /\/BaseFont \/Helvetica /);
  assertKept(letterFacts(ENGLISH_LETTER, ['Acme Corp.', 'Dana Levi']), await pdfToText(bytes), 'letter .pdf');
});

test("a Hebrew letter's .docx marks its Hebrew paragraphs right to left and reads back whole", () => {
  const bytes = buildLetterDocx(HEBREW_LETTER, { paper: 'a4', head: HEAD });
  const xml = readZipEntry(bytes, 'word/document.xml')!.toString('utf8');
  assert.match(xml, /<w:p><w:pPr><w:bidi\/><\/w:pPr><w:r><w:rPr><w:b\/><w:rtl\/><\/w:rPr><w:t xml:space="preserve">דנה לוי</);
  assert.ok(!/<w:bidi\/><\/w:pPr><w:r><w:t xml:space="preserve">22 October 2026/.test(xml), 'an English line stays left to right');
  assertKept(letterFacts(HEBREW_LETTER, ['דנה לוי', 'חברת אלפא בע"מ']), docxToText(bytes), 'letter .docx');
});

/* ---------- a .docx as Word writes Hebrew ---------- */

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string, rtl = true) => `<w:r><w:rPr>${rtl ? '<w:rtl/>' : ''}<w:lang w:bidi="he-IL"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (...runs: string[]) => `<w:p><w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr>${runs.join('')}</w:p>`;

/** Word cuts runs wherever an edit, a spell check or a language switch happened: inside a name, around a number, before a percent sign. */
function wordStyleDocx(): Buffer {
  const body = [
    para(run('דנ'), run('ה ל'), run('וי')),
    para(run('dana.levi@example.com', false), run(' | '), run('+972 54-', false), run('123-4567', false)),
    para(run('חברת אלפא בע"מ'), run(' | '), run('03/2019', false), run(' – '), run('06/2024', false)),
    para(run('ניהלתי צוות של '), run('5', false), run(' מהנדסים ב-'), run('Python', false), run(' והקטנתי את זמן התגובה ב-'), run('40', false), run('%')),
    `<w:tbl><w:tr><w:tc>${para(run('תקציב'))}</w:tc><w:tc>${para(run('₪'), run('250,000', false))}</w:tc></w:tr></w:tbl>`,
    para(run('מרץ '), run('2016', false), run('\u00A0— '), run('פברואר 2019')),
  ].join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>', 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(document, 'utf8') },
  ]);
}

test('a .docx whose Hebrew Word cut into runs reads back as the words it shows', () => {
  const readBack = docxToText(wordStyleDocx());
  const facts: Fact[] = [
    { kind: 'name', text: 'דנה לוי' },
    { kind: 'name', text: 'חברת אלפא בע"מ' },
    ...factsIn('dana.levi@example.com +972 54-123-4567 03/2019 06/2024 5 Python 40% ₪250,000 מרץ 2016 פברואר 2019'),
  ];
  assertKept(facts, readBack, 'Word-style .docx');
  assert.ok(readBack.includes('ניהלתי צוות של 5 מהנדסים ב-Python והקטנתי את זמן התגובה ב-40%'), readBack);
});

test('Hebrew text files are read as they are, in .txt and .md alike', async () => {
  const text = 'דנה לוי\nמנהל מוצר בכיר\n\nניהלתי צוות של 5 מהנדסים והקטנתי את זמן התגובה ב-40% מאז מרץ 2019, ובנוסף הובלתי השקה ל-1,200 לקוחות בתקציב של ₪250,000. '.repeat(2);
  for (const name of ['resume.txt', 'resume.md']) {
    const readBack = await extractResumeText(name, Buffer.from(text, 'utf8'));
    assertKept(letterFacts(text, ['דנה לוי']), readBack, name);
  }
});

/* ---------- the reader the writer plans for ---------- */

test('reader-bidi.ts reads a drawn line as pdf.js does', async () => {
  const lines = [
    'מרץ 2016 – פברואר 2019',
    'מרץ 2016 - פברואר 2019',
    '03/2019 – 06/2024',
    'מנהל מוצר עם 12 שנות ניסיון במוצרי SaaS ו-B2B, מתוכן 5 שנים.',
    'תל אביב · dana@example.com · +972 54-123-4567',
    'בתקציב של ₪250,000 (במקום ₪400,000).',
  ];
  const doc = new PDFDocument({ size: 'A4' });
  doc.registerFont('body', REGULAR);
  doc.font('body').fontSize(12);
  // Drawn exactly as given: the glyphs in the order of the string, never reordered by fontkit.
  const inner = doc as unknown as { _font: { font: { layout: (...a: unknown[]) => unknown } } };
  const font = inner._font.font;
  const layout = font.layout.bind(font);
  font.layout = (str: unknown, features: unknown) => layout(str, features, undefined, undefined, 'ltr');
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const drawn = lines.map((l) => visualOrder(l, 'rtl'));
  drawn.forEach((d, i) => doc.text(d, 72, 80 + i * 30, { lineBreak: false }));
  doc.end();
  const pdf = await getDocumentProxy(new Uint8Array(await done));
  const items = ((await (await pdf.getPage(1)).getTextContent()).items as { str: string }[]).map((it) => it.str).filter((s) => s.length > 0);
  assert.deepEqual(items, drawn.map(readerOrder));
});
