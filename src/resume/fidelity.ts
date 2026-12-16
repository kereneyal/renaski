import type { JsonResume } from './json-resume';

/*
 * Whether a document a person sends still says what its source said (backlog
 * item 20, spec §15): every name, number, date, address and link that went
 * into a .docx or a .pdf has to come back out of it, in reading order, when a
 * parser reads the file. Hebrew is where this breaks — a run drawn reversed
 * turns "40%" into "%04" and a name into its mirror — so the check reads the
 * facts, not the layout. Pure: the tests render a file, read it back with the
 * product's own readers, and ask this module what was lost.
 */

export type FactKind = 'name' | 'email' | 'link' | 'phone' | 'date' | 'number';

export interface Fact {
  kind: FactKind;
  text: string;
}

/** Marks a text layer may carry that a reader does not see: direction marks and isolates, zero-width joiners, the soft hyphen. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/** One way of writing a text, whatever the file did to its spacing, its dashes and its invisible marks. */
export function readingForm(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/(\d) %/g, '$1%')
    .trim()
    .toLowerCase();
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const LINK = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s,;)]*)?/giu;
const PHONE = /\+?\(?\d[\d ().-]{6,}\d/g;
const MONTHS =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר';
const DATE = new RegExp(`(?:(?:${MONTHS})\\.?\\s+\\d{4}|\\d{4}-\\d{2}(?:-\\d{2})?|\\d{1,2}[./]\\d{1,2}[./]\\d{4}|\\d{1,2}[./]\\d{4})`, 'giu');
/** A number as written: its sign, its currency, its separators, its percent. */
const NUMBER = /[₪$€£]?\d+(?:[.,]\d+)*(?:\s?%|[kKmM]\b|\+)?/g;

function take(text: string, re: RegExp, kind: FactKind, out: Fact[]): string {
  return text.replace(re, (m) => {
    const trimmed = m.replace(/[.\s]+$/, '');
    out.push({ kind, text: trimmed });
    return ' '.repeat(m.length);
  });
}

/**
 * The facts a text states, each as written. Addresses and links go first so
 * their digits are not read again as numbers, then phones, dates, numbers.
 */
export function factsIn(text: string): Fact[] {
  const out: Fact[] = [];
  let rest = text.normalize('NFKC');
  rest = take(rest, EMAIL, 'email', out);
  rest = take(rest, LINK, 'link', out);
  rest = take(rest, PHONE, 'phone', out);
  rest = take(rest, DATE, 'date', out);
  take(rest, NUMBER, 'number', out);
  return out;
}

/** The names a resume carries — the person, the employers, the schools, the titles — and every fact in every line of it. */
export function resumeFacts(resume: JsonResume): Fact[] {
  const names: string[] = [
    resume.basics.name ?? '',
    resume.basics.label ?? '',
    ...resume.work.flatMap((w) => [w.name ?? '', w.position ?? '']),
    ...resume.education.map((e) => e.institution ?? ''),
    ...resume.projects.map((p) => p.name ?? ''),
    ...resume.certificates.flatMap((c) => [c.name ?? '', c.issuer ?? '']),
  ];
  const lines: string[] = [
    resume.basics.email ?? '',
    resume.basics.phone ?? '',
    resume.basics.url ?? '',
    resume.basics.summary ?? '',
    ...resume.work.flatMap((w) => [w.startDate ?? '', w.endDate ?? '', w.summary ?? '', w.after ?? '', ...w.highlights]),
    ...resume.education.flatMap((e) => [e.startDate ?? '', e.endDate ?? '']),
    ...resume.projects.flatMap((p) => [p.description ?? '', ...p.highlights]),
    ...resume.certificates.map((c) => c.date ?? ''),
    ...resume.skills.flatMap((s) => s.keywords),
  ];
  return dedupe([
    ...names.filter((n) => n.trim().length > 0).map((text): Fact => ({ kind: 'name', text: text.trim() })),
    ...lines.flatMap(factsIn),
  ]);
}

function dedupe(facts: Fact[]): Fact[] {
  const seen = new Set<string>();
  return facts.filter((f) => {
    const key = `${f.kind}:${readingForm(f.text)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A phone is the same phone in any spacing: its digits, and its plus. */
const phoneKey = (s: string) => s.replace(/[^\d+]/g, '');

/**
 * The facts the read-back text does not carry, as the source wrote them. A
 * name or a number has to come back whole and in reading order: "nohtyP" for
 * "Python", or "%04" for "40%", is a loss, not a match.
 */
export function lostFacts(facts: readonly Fact[], readBack: string): Fact[] {
  const read = readingForm(readBack);
  const phones = new Set(factsIn(readBack).filter((f) => f.kind === 'phone').map((f) => phoneKey(f.text)));
  const digits = phoneKey(readBack);
  return facts.filter((f) => {
    if (f.kind === 'phone') return !phones.has(phoneKey(f.text)) && !digits.includes(phoneKey(f.text).replace('+', ''));
    return !read.includes(readingForm(f.text));
  });
}

/** Facts the read-back states that the source did not: a digit a file invented or turned around. */
export function addedNumbers(source: string, readBack: string): string[] {
  const have = new Set(factsIn(source).filter((f) => f.kind === 'number').map((f) => readingForm(f.text)));
  return factsIn(readBack)
    .filter((f) => f.kind === 'number' && !have.has(readingForm(f.text)))
    .map((f) => f.text);
}
