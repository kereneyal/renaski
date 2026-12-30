/*
 * What a posting says it asks for and offers, read off its own words.
 * Pure, deterministic, no AI.
 *
 * Every field has an `unknown` (or an empty list): a posting that does not
 * mention experience has no experience requirement *that we know of*, and
 * that is what is stored. Nothing is inferred from the occupation here; a
 * caller that wants the occupation's usual expectation reads the taxonomy
 * and says so.
 */

export type ExperienceRequirement = 'none-required' | 'required' | 'unknown';
export type DegreeRequirement = 'required' | 'advantage' | 'not-required' | 'unknown';
export type EmploymentType = 'full-time' | 'part-time' | 'temporary' | 'freelance';

export interface Shifts {
  night: boolean;
  weekend: boolean;
}

export interface PostingRequirements {
  experience: ExperienceRequirement;
  /** The smallest number of years the posting names, when it names one. */
  minYears: number | null;
  degree: DegreeRequirement;
  /** Licence ids the posting itself names. */
  licenses: string[];
  employmentTypes: EmploymentType[];
  /** null: the posting says nothing about shifts. */
  shifts: Shifts | null;
  /** Languages the posting asks the candidate to speak; never the language it is written in. */
  languages: string[];
}

const NO_EXPERIENCE = [
  /ללא\s+(?:צורך\s+ב)?ניסיון/u,
  /(?:לא\s+נדרש|אין\s+צורך\s+ב)\s*ניסיון/u,
  /\bno\s+(?:prior\s+|previous\s+)?experience\s*(?:is\s+)?(?:required|necessary|needed)?/i,
  /\bentry[-\s]level\b/i,
  /\bwe\s+(?:will\s+)?train\b|הכשרה\s+מלאה\s+במקום|הכשרה\s+תינתן/iu,
];
const EXPERIENCE = [
  /(\d+)\s*\+?\s*(?:שנות|שנים\s+של)\s+ניסיון/u,
  /ניסיון\s+של\s+(\d+)/u,
  /(\d+)\s*\+?\s*years?\s+(?:of\s+)?(?:\w+\s+){0,3}experience/i,
  /ניסיון\s+(?:מוכח|קודם|רלוונטי)\s*(?:ב|של|-)?\s*\S+\s*[-–]?\s*חובה/u,
  /(?<!\bno\s+(?:prior\s+|previous\s+)?)\bexperience\s+(?:is\s+)?required\b/i,
];

const DEGREE_REQUIRED = [
  /תואר\s+(?:ראשון|שני|אקדמי|ב\S+)?\s*(?:\S+\s+){0,3}[-–]?\s*(?:חובה|נדרש)/u,
  /\b(?:bachelor'?s|master'?s|university|academic)\s+degree\s+(?:in\s+\S+\s+)?(?:is\s+)?(?:required|mandatory)\b/i,
  /\bdegree\s+(?:is\s+)?required\b/i,
];
const DEGREE_ADVANTAGE = [
  /תואר\s+(?:ראשון|שני|אקדמי)?\s*(?:\S+\s+){0,3}[-–]?\s*יתרון/u,
  /\bdegree\s+(?:is\s+)?(?:an?\s+)?(?:advantage|plus|preferred|nice to have)\b/i,
];
const DEGREE_NOT_REQUIRED = [/(?:לא\s+נדרש|אין\s+צורך\s+ב|ללא\s+)\s*תואר/u, /\bno\s+degree\s+(?:is\s+)?required\b/i];

const LICENSES: [string, RegExp][] = [
  ['driving-license-c', /ר(?:י)?שיון\s+(?:נהיגה\s+)?(?:דרגה\s+|סוג\s+)?(?:C1?|CE|משאית)(?![A-Za-z])|\bCDL\b|\bclass\s+C\s+licen[cs]e/iu],
  ['driving-license-d', /ר(?:י)?שיון\s+(?:נהיגה\s+)?(?:דרגה\s+|סוג\s+)?(?:D1?|אוטובוס)(?![A-Za-z])|\bbus\s+licen[cs]e/iu],
  ['driving-license-b', /ר(?:י)?שיון\s+(?:נהיגה\s+)?(?:דרגה\s+|סוג\s+)?(?:B|ב['׳])(?![A-Za-z])|\bdriving\s+licen[cs]e\b|ר(?:י)?שיון\s+נהיגה(?!\s+(?:דרגה\s+|סוג\s+)?(?:C|D|משאית|אוטובוס))/iu],
  ['forklift-license', /ר(?:י)?שיון\s+(?:ל)?מלגזה|\bforklift\s+(?:licen[cs]e|certificat)/iu],
  ['nursing-license', /ר(?:י)?שיון\s+(?:ל)?סיעוד|ר(?:י)?שיון\s+(?:משרד\s+הבריאות|אחות|אח\s+מוסמך)|\bnursing\s+licen[cs]e|\bRN\s+licen[cs]e/iu],
  ['teaching-license', /תעודת\s+הוראה|ר(?:י)?שיון\s+הוראה|\bteaching\s+(?:licen[cs]e|certificat)/iu],
  ['electrician-license', /ר(?:י)?שיון\s+חשמלאי|חשמלאי\s+(?:מוסמך|ראשי|מעשי|בודק)|\belectrician\s+licen[cs]e/iu],
  ['cpa-license', /רו["״]?ח\s+מוסמך|\bcertified\s+public\s+accountant\b|\bCPA\s+licen[cs]e/iu],
  ['firearm-license', /ר(?:י)?שיון\s+(?:נשיאת\s+)?נשק|\bfirearms?\s+licen[cs]e/iu],
];

const EMPLOYMENT: [EmploymentType, RegExp][] = [
  ['full-time', /משרה\s+מלאה|\bfull[-\s]time\b/iu],
  ['part-time', /משרה\s+חלקית|חצי\s+משרה|\bpart[-\s]time\b/iu],
  ['temporary', /עבודה\s+זמנית|משרה\s+זמנית|עונתי|\btemporary\b|\bseasonal\b/iu],
  ['freelance', /פרילנס|\bfreelance\b|\bcontractor\b/iu],
];

const SHIFTS = /משמרות|משמרת\s+(?:בוקר|ערב|לילה)|\bshifts?\b|\bshift\s+work\b/iu;
const NIGHT = /משמרות?\s+לילה|לילות|\bnight\s+shifts?\b|\bovernight\b/iu;
const WEEKEND = /סופ["״]?ש|סופי\s+שבוע|שישי|שבת|\bweekends?\b/iu;

const LANGUAGES: [string, RegExp][] = [
  ['he', /עברית|\bhebrew\b/iu],
  ['en', /אנגלית|\benglish\b/iu],
  ['ar', /ערבית|\barabic\b/iu],
  ['ru', /רוסית|\brussian\b/iu],
  ['am', /אמהרית|\bamharic\b/iu],
  ['fr', /צרפתית|\bfrench\b/iu],
];
/** A language counts only in a sentence that asks for it. */
const LANGUAGE_ASK = /שליטה|דובר|ברמה|ברמת|שפת\s+אם|\bfluen|\bproficien|\brequired\b|\bnative\b|\bspeaks?\b/iu;

function sentences(text: string): string[] {
  return text.split(/[\n.;!?•]+/u).map((s) => s.trim()).filter((s) => s.length > 0);
}

function anyOf(patterns: RegExp[], text: string): boolean {
  return patterns.some((p) => p.test(text));
}

function smallestYears(text: string): number | null {
  let min: number | null = null;
  for (const p of EXPERIENCE) {
    const m = p.exec(text);
    const n = m && m[1] ? Number(m[1]) : NaN;
    if (Number.isFinite(n) && n > 0 && n < 50) min = min === null ? n : Math.min(min, n);
  }
  return min;
}

export function readRequirements(title: string, description: string | null | undefined): PostingRequirements {
  const text = `${title}\n${description ?? ''}`;
  const none = anyOf(NO_EXPERIENCE, text);
  const asks = anyOf(EXPERIENCE, text);
  // Both said: the posting contradicts itself, and we do not pick a side.
  const experience: ExperienceRequirement = none && !asks ? 'none-required' : asks && !none ? 'required' : 'unknown';

  const degree: DegreeRequirement = anyOf(DEGREE_NOT_REQUIRED, text)
    ? 'not-required'
    : anyOf(DEGREE_ADVANTAGE, text)
      ? 'advantage'
      : anyOf(DEGREE_REQUIRED, text)
        ? 'required'
        : 'unknown';

  const licenses = LICENSES.filter(([, p]) => p.test(text)).map(([id]) => id);
  const employmentTypes = EMPLOYMENT.filter(([, p]) => p.test(text)).map(([t]) => t);
  const shifts = SHIFTS.test(text) ? { night: NIGHT.test(text), weekend: WEEKEND.test(text) } : null;

  const languages = new Set<string>();
  for (const s of sentences(text)) {
    if (!LANGUAGE_ASK.test(s)) continue;
    for (const [code, p] of LANGUAGES) if (p.test(s)) languages.add(code);
  }

  return {
    experience,
    minYears: experience === 'required' ? smallestYears(text) : null,
    degree,
    licenses,
    employmentTypes,
    shifts,
    languages: [...languages],
  };
}
