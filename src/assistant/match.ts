import { employerKey } from '../employer';
import { hebrewStems } from './intent';

/*
 * Which company a question names (ADR 1084), pure. The assistant does not
 * look for names in the question; it holds every company this install knows
 * the person engaged with against the question's words, three ways, each
 * said back to the person:
 *
 * - `name`: the company's name, or every word of it, written in the question
 *   (whole words, the employer key's folding — "Monday.com" = "monday com");
 * - `alias`: a spelling the person listed in employer-aliases.json;
 * - `part`: one distinctive word of a longer name ("Leumi" of "Bank
 *   Leumi", "Sheba" of "Sheba Medical Center"), when no other company this
 *   install knows carries it;
 * - `sounds`: a Hebrew word whose consonants are the Latin name's
 *   ("מאנדיי" ~ "Monday"). A guess, and labelled one: only for a word of
 *   three consonants or more, never for a common Hebrew word;
 * - `typo`: a Latin word one letter away from a name of five letters or
 *   more ("Tnuvah", "monady"), two from one of nine or more. A guess too.
 */

export interface KnownCompany {
  /** employer.ts:employerKey of the company: what jobs, contacts and targets share. */
  key: string;
  /** The names it is stored under, as written. */
  names: readonly string[];
}

export type MatchHow = 'name' | 'alias' | 'part' | 'sounds' | 'typo' | 'sector';

export interface CompanyMatch {
  key: string;
  name: string;
  how: MatchHow;
  /** The question's word that matched. */
  word: string;
}

/** Words the sound-alike reading never uses: they are words of the question, not names. */
const HEBREW_STOP = new Set(
  [
    'מגייסת', 'מגייס', 'התקשרה', 'התקשר', 'תזכיר', 'תזכירי', 'משרה', 'המשרה', 'משרות', 'סטטוס', 'הסטטוס', 'שלב', 'הבא', 'מועמדות',
    'הגשתי', 'שלחתי', 'דרישות', 'הדרישות', 'העיקריות', 'הערות', 'שאלות', 'הכנתי', 'לקראתה', 'לקראת', 'שבוע', 'שבועיים', 'שעבר',
    'דיברתי', 'שדיברתי', 'עליה', 'עליו', 'אילו', 'איזו', 'איזה', 'מתי', 'מאז', 'קרה', 'מחכה', 'תשובה', 'יותר', 'אליי', 'אלי',
    'שלי', 'שלה', 'שלו', 'הייתה', 'היה', 'בבנק', 'בנק', 'חברה', 'החברה', 'תפקיד', 'התפקיד', 'ראיון', 'ראיונות', 'מגייסות',
    'לבקש', 'בקש', 'ביקש', 'בקשה', 'כדאי', 'שכר', 'משכורת', 'מעקב', 'משימות', 'משימה', 'שמרתי', 'שמורות', 'שמורה', 'פתוחות',
    'הבאה', 'קרוב', 'קרובים', 'השיחה', 'שיחה', 'הפגישה', 'פגישה', 'רשמתי', 'כתבתי', 'הסיכוי', 'סיכוי', 'אקבל', 'תשלח', 'שלח',
    'הודעה', 'תכתוב', 'תגיש', 'תעדכן', 'עדכן', 'בשבילי', 'מעוניין', 'מעוניינת', 'עדיין', 'הייתי', 'מהבית', 'במשרד', 'מהמשרד',
    'עומד', 'עומדת', 'קורה', 'איפה', 'מול', 'הקשר', 'איש', 'בעבודה', 'עבודה', 'חולים', 'ספר', 'חזר', 'חזרה', 'ענה', 'ענתה',
  ].map((w) => w),
);

/** Words of a company's name too common to name it on their own ("Bank" of "Bank Leumi"). */
const PART_STOP = new Set([
  'bank', 'medical', 'center', 'centre', 'ministry', 'the', 'and', 'international', 'global', 'services', 'solutions', 'hospital',
  'school', 'university', 'college', 'education', 'health', 'care', 'company', 'corporation', 'corp', 'inc', 'ltd', 'limited',
  'holdings', 'industries', 'national', 'city', 'municipality', 'office', 'insurance', 'consulting', 'partners', 'digital', 'data',
]);

/** Latin words of a question never read as a misspelt name. */
const TYPO_STOP = new Set([
  'about', 'after', 'again', 'apply', 'applied', 'called', 'calling', 'status', 'stage', 'there', 'their', 'these', 'those', 'which',
  'where', 'while', 'would', 'could', 'should', 'still', 'since', 'saved', 'notes', 'requirements', 'interview', 'recruiter',
  'today', 'tomorrow', 'yesterday', 'month', 'weeks', 'answer', 'heard', 'going', 'hybrid', 'remote', 'salary', 'tasks',
]);

/** Hebrew letters as consonant classes; vowels-letters (א ה ע, a single ו or י) carry none. */
const HE_CLASS: Record<string, string> = {
  ב: 'B', ג: 'G', ד: 'D', ז: 'Z', ח: 'H', ט: 'T', כ: 'K', ך: 'K', ל: 'L', מ: 'M', ם: 'M', נ: 'N', ן: 'N',
  ס: 'S', פ: 'P', ף: 'P', צ: 'S', ץ: 'S', ק: 'K', ר: 'R', ש: 'S', ת: 'T',
};

/** The consonant skeleton of a Hebrew word: "מאנדיי" → "MND", "וויקס" → "WKS" (a consonant vav is W, a bet B). */
export function hebrewSkeleton(word: string): string {
  let out = '';
  for (let i = 0; i < word.length; i++) {
    const ch = word[i]!;
    if (ch === 'ו') {
      // A doubled vav, or one opening the word, is a consonant (v / w); a single one inside is a vowel.
      if (word[i + 1] === 'ו') {
        out += 'W';
        i++;
      } else if (i === 0) out += 'W';
      continue;
    }
    if (ch === "'" || ch === '׳') {
      // ג׳ / צ׳ / ז׳: the sound changes, the class barely does.
      continue;
    }
    const cls = HE_CLASS[ch];
    if (cls) out += cls;
  }
  return out;
}

/** The consonant skeleton of a Latin name in the same classes: "monday" → "MND", "wix" → "WKS", "tnuva" → "TNV". */
export function latinSkeleton(word: string): string {
  const w = word
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/sh|ch|th/g, (m) => (m === 'th' ? 't' : m === 'sh' ? 's' : 'h'))
    .replace(/c(?=[eiy])/g, 's')
    .replace(/x/g, 'ks')
    .replace(/(.)\1+/g, '$1');
  const map: Record<string, string> = { b: 'B', v: 'V', w: 'W', f: 'P', p: 'P', g: 'G', j: 'G', d: 'D', z: 'Z', h: 'H', t: 'T', k: 'K', c: 'K', q: 'K', l: 'L', m: 'M', n: 'N', s: 'S', r: 'R' };
  let out = '';
  for (const ch of w) out += map[ch] ?? '';
  // "h" at the end of a Latin word ("Hapoalim" opens with it, "Leumi" has none) is often silent.
  return out;
}

/**
 * Whether a Hebrew skeleton is a Latin one. A Latin v is written ב or ו in
 * Hebrew, so it meets either; a b only ב, a w only ו — so "לבקש" (to ask) is
 * not "Wix".
 */
export function skeletonsMatch(hebrew: string, latin: string): boolean {
  if (hebrew.length !== latin.length) return false;
  for (let i = 0; i < hebrew.length; i++) {
    const h = hebrew[i]!;
    const l = latin[i]!;
    if (h === l) continue;
    if (l === 'V' && (h === 'B' || h === 'W')) continue;
    return false;
  }
  return true;
}

/** Edits between two words, a swap of neighbours counted as one (optimal string alignment). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

const HEBREW = /^[\u0590-\u05ff'׳]+$/;
const LATIN = /^[a-z]+$/;
const TYPO_MIN = 5;
const TYPO_TWO = 9;
const MIN_SKELETON = 3;

/** Words a company's name carries that people leave out when they say it ("monday.com" is "monday"). */
const GENERIC_TAIL = new Set(['com', 'io', 'ai', 'co', 'net', 'org', 'app', 'dev', 'tech', 'technologies', 'technology', 'labs', 'software', 'systems', 'group', 'israel', 'il']);

/** The key's words as the question would have to write them, a generic tail left off when a word of four letters or more is left. */
function keyWords(name: string): string[] {
  const words = (employerKey(name) ?? '').split(' ').filter((w) => w.length > 0);
  let end = words.length;
  while (end > 1 && GENERIC_TAIL.has(words[end - 1]!)) end--;
  const core = words.slice(0, end);
  return core.join('').length >= 4 ? core : words;
}

function containsRun(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0) return false;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * The companies a question names. `aliases` maps a company key to the
 * spellings the person listed. A company matched by its name or an alias is
 * returned on its own; the sound-alike guesses only when nothing matched
 * better, because a name written out outranks a resemblance.
 */
export function matchCompanies(words: readonly string[], companies: readonly KnownCompany[], aliases: Readonly<Record<string, readonly string[]>> = {}): CompanyMatch[] {
  const folded = (employerKey(words.join(' ')) ?? '').split(' ');
  const stems = words.flatMap((w) => (HEBREW.test(w) ? hebrewStems(w) : [w]));
  const exact: CompanyMatch[] = [];
  const parts: CompanyMatch[] = [];
  const guesses: CompanyMatch[] = [];
  // How many of the companies carry each distinctive word: a word two of them share names neither.
  const carriers = new Map<string, number>();
  for (const company of companies) {
    const own = new Set(company.names.flatMap((n) => distinctiveWords(n)));
    for (const w of own) carriers.set(w, (carriers.get(w) ?? 0) + 1);
  }
  for (const company of companies) {
    let found: CompanyMatch | null = null;
    for (const name of company.names) {
      const kw = keyWords(name);
      // A one-word key of two letters ("hp") is too easily a word of the question; it needs its own case.
      if (kw.length === 1 && kw[0]!.length < 3) continue;
      if (containsRun(folded, kw)) {
        found = { key: company.key, name, how: 'name', word: kw.join(' ') };
        break;
      }
    }
    if (!found) {
      for (const alias of aliases[company.key] ?? []) {
        const aw = (employerKey(alias) ?? alias.toLowerCase()).split(' ');
        if (containsRun(folded, aw) || stems.includes(alias.toLowerCase())) {
          found = { key: company.key, name: company.names[0] ?? company.key, how: 'alias', word: alias };
          break;
        }
      }
    }
    if (found) {
      exact.push(found);
      continue;
    }
    const distinctive = [...new Set(company.names.flatMap((n) => distinctiveWords(n)))].filter((w) => carriers.get(w) === 1);
    const part = distinctive.find((w) => folded.includes(w));
    if (part) {
      parts.push({ key: company.key, name: company.names[0] ?? company.key, how: 'part', word: part });
      continue;
    }
    const latin = [...new Set(company.names.flatMap((n) => [keyWords(n)[0] ?? '', ...distinctiveWords(n)]))].map(latinSkeleton).filter((s) => s.length >= MIN_SKELETON);
    let guess: CompanyMatch | null = null;
    for (const w of words) {
      if (!HEBREW.test(w)) continue;
      const hit = hebrewStems(w).find((stem) => !HEBREW_STOP.has(stem) && stem.length >= 3 && latin.some((l) => skeletonsMatch(hebrewSkeleton(stem), l)));
      if (hit) {
        guess = { key: company.key, name: company.names[0] ?? company.key, how: 'sounds', word: hit };
        break;
      }
    }
    if (!guess) {
      const targets = [...new Set(company.names.flatMap((n) => [keyWords(n).join(''), ...distinctive]))].filter((x) => x.length >= TYPO_MIN);
      for (const w of folded) {
        if (!LATIN.test(w) || w.length < TYPO_MIN || TYPO_STOP.has(w)) continue;
        const near = targets.find((x) => x !== w && editDistance(w, x) <= (x.length >= TYPO_TWO ? 2 : 1));
        if (near) {
          guess = { key: company.key, name: company.names[0] ?? company.key, how: 'typo', word: w };
          break;
        }
      }
    }
    if (guess) guesses.push(guess);
  }
  if (exact.length > 0) return exact;
  if (parts.length > 0) return parts;
  return guesses;
}

/** The words of a name that could name it alone: four letters or more, not a generic word. */
function distinctiveWords(name: string): string[] {
  return (employerKey(name) ?? '').split(' ').filter((w) => w.length >= 4 && !GENERIC_TAIL.has(w) && !PART_STOP.has(w));
}
