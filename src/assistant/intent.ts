/*
 * What a question to the assistant asks (ADR 1084), pure: no I/O, no model.
 * The reading is deliberately plain — a handful of words in English and in
 * Hebrew decide the intent, a number of days or weeks the waiting threshold,
 * a phrase like "last week" the period — so that what the assistant
 * understood can always be said back to the person, and a question it did
 * not understand is answered as such instead of being guessed at.
 */

const INTENTS = ['status', 'timeline', 'prep', 'waiting', 'find', 'upcoming', 'tasks', 'saved', 'list'] as const;
export type Intent = (typeof INTENTS)[number];

/** A period the question names, as whole days relative to today in the dashboard's zone. */
export type PeriodName = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'lastMonth';

export interface ParsedQuestion {
  /** The intent the words name; null when none of them does. */
  intent: Intent | null;
  /** The waiting threshold in days ("more than two weeks" = 14); null when none is given. */
  waitDays: number | null;
  period: PeriodName | null;
  /** Words that point back at the job already in the conversation ("her requirements", "that job"). */
  refersBack: boolean;
  /** A pick among the options the last answer offered: 1-based, or null. */
  pick: number | null;
  /** The question's words, lower-cased, Hebrew one-letter prefixes kept: the company matcher reads them. */
  words: string[];
  /** Sector words the question names ("bank"), for a search by partial information. */
  sectorWords: string[];
  /** The question asks the assistant to do something (send, apply, change): it only reads, and says so. */
  writeRequest: boolean;
  /** The question asks for advice or a prediction ("should I", "will I get it"): nothing on record answers it. */
  advice: boolean;
  /** A language the assistant does not read questions in, by its script or its words; null for Hebrew and English. */
  foreign: ForeignLanguage | null;
  /** The work arrangement the question asks about, as stored on a job. */
  workplace: 'REMOTE' | 'HYBRID' | 'ONSITE' | null;
  /** The question asks about pay: that a salary is listed, or a figure to compare it with. */
  salary: 'listed' | 'threshold' | null;
}

/** Languages whose questions are recognised as such, to say they are not read; the interface may be translated into some. */
export type ForeignLanguage = 'uk' | 'ru' | 'es' | 'fr' | 'ar' | 'other';

/** The longest question the assistant reads: beyond it the rest is not read, and the page says so. */
export const MAX_QUESTION_CHARS = 500;

const DAY = 1;
const WEEK = 7;
const MONTH = 30;

/** Each intent's words. Hebrew stems are matched at the start of a word, after any one-letter prefix. */
const INTENT_WORDS: Record<Intent, { en: RegExp; he: readonly string[] }> = {
  waiting: {
    en: /\b(waiting|wait(ed)? for|no (answer|reply|response|news)|haven'?t (heard|answered|replied)|hasn'?t (heard|answered|replied|got back)|not heard|still pending|pending|heard back|answered me|got back to me)\b/,
    he: ['מחכה', 'ממתין', 'ממתינה', 'מחכים', 'ממתינות', 'ממתינים', 'לא ענו', 'לא חזרו', 'לא חזר', 'לא חזרה', 'לא ענה', 'לא ענתה', 'אין תשובה', 'בלי תשובה', 'לא קיבלתי תשובה'],
  },
  upcoming: {
    en: /\b((next|upcoming|scheduled) (interview|call|meeting|round)s?|(interview|call|meeting|round)s? (coming up|ahead|scheduled|planned)|when is (my|the) (next )?(interview|call|meeting|round)|any (interview|call|meeting)s?\b.*\b(coming|ahead|scheduled|planned|this week|next week)|anything (scheduled|planned|coming up))\b/,
    he: ['הראיון הבא', 'ראיון הבא', 'השיחה הבאה', 'שיחה הבאה', 'הפגישה הבאה', 'ראיונות קרובים', 'הראיונות הקרובים', 'מתי הראיון', 'מתי השיחה', 'מתי הפגישה', 'ראיון מתוכנן', 'ראיונות מתוכננים'],
  },
  tasks: {
    en: /\b(follow[- ]?ups?|tasks?|to-?dos?|overdue|reminders?)\b/,
    he: ['מעקב', 'משימות', 'משימה', 'תזכורות', 'תזכורת', 'באיחור'],
  },
  saved: {
    en: /\b(saved|(jobs|roles|positions|ones) did i save|bookmarked|shortlist(ed)?|haven'?t applied|not (yet )?applied|didn'?t apply|never applied)\b/,
    he: ['שמרתי', 'שמורות', 'שמורה', 'השמורות', 'השמורה', 'עדיין לא הגשתי', 'לא הגשתי'],
  },
  list: {
    en: /\b(which (jobs|roles|positions)|all (of )?my (jobs|roles|positions|applications)|what (jobs|roles|positions) (did|have) i|jobs did i apply|(list|show) (me )?(the |my |all )?(jobs|roles|positions|applications)( i| at| with)|jobs i (applied|interviewed) (to|for|at))\b/,
    he: ['לאילו משרות', 'אילו משרות', 'כל המשרות', 'כל המועמדויות', 'לאילו תפקידים', 'אילו תפקידים'],
  },
  timeline: {
    en: /\b(when did i (apply|send|submit)|how long ago|what happened|since then|history|timeline|applied on)\b/,
    he: ['מתי הגשתי', 'מתי שלחתי', 'מתי פניתי', 'לפני כמה זמן', 'מה קרה', 'מאז', 'היסטוריה', 'ציר זמן'],
  },
  prep: {
    en: /\b(requirements?|requirments?|requierments?|require|qualifications?|notes?|questions? (i|to)|prepare|prep|ask them|ask for|asks for|looking for)\b/,
    he: ['דרישות', 'הדרישות', 'דרישה', 'הערות', 'ההערות', 'שאלות', 'הכנתי', 'להתכונן', 'הכנה', 'כישורים', 'רשמתי', 'כתבתי'],
  },
  status: {
    en: /\b(status|stage|stand|where am i|news|going on|update on|contact|which (job|role|position)|what (job|role|position)|recruiter|called me|calling|call from|on the phone)\b/,
    he: ['סטטוס', 'מצב', 'המצב', 'שלב', 'איזו משרה', 'איזה תפקיד', 'על מה', 'מגייסת', 'מגייס', 'התקשרה', 'התקשר', 'התקשרו', 'מתקשרת', 'משרה', 'מה קורה', 'איפה אני', 'עומד', 'עומדת', 'איש הקשר', 'איש קשר'],
  },
  find: {
    en: /\b(talked about|spoke about|the one (at|from)|that (job|role) (at|in)|which one)\b/,
    he: ['דיברתי', 'שדיברתי', 'שדיברנו', 'ההיא', 'ההוא'],
  },
};

/** A meeting word beside a word for soon or next: "יש לי ראיונות בקרוב?" asks what is ahead. */
const MEETING_HE = ['ראיון', 'ראיונות', 'שיחה', 'שיחות', 'פגישה', 'פגישות'];
const SOON_HE = ['בקרוב', 'הקרוב', 'הקרובה', 'הקרובים', 'הקרובות', 'קרובים', 'קרובות', 'מתוכנן', 'מתוכננת', 'מתוכננים'];

/** The order intents are tried in: a question naming waiting or a timeline also says "status", so those win. */
const INTENT_ORDER: readonly Intent[] = ['waiting', 'upcoming', 'tasks', 'saved', 'list', 'timeline', 'prep', 'find', 'status'];

const REFERS_BACK_EN = /\b(her|his|its|it|there|that (job|role|one|position)|this (job|role|one|position)|the same|and what|and when|and who|what about|the interview|the call)\b/;
const REFERS_BACK_HE = ['שלה', 'שלו', 'שם', 'המשרה הזאת', 'המשרה הזו', 'התפקיד הזה', 'אותה', 'אותו', 'ומה', 'ומתי', 'ומי', 'ואיזה', 'ואילו', 'לקראתה', 'לקראתו'];

/*
 * A request to act. The assistant only reads (ADR 1084): a question that asks
 * it to send, apply or change something is answered with that, never routed
 * to an answer about the record. English: an imperative opening the question,
 * "can you …", or "for me" beside one of the verbs. Hebrew: the imperative or
 * second-person future of the same verbs.
 */
const ACT_VERBS = 'send|email|e-mail|write|message|reply|respond|apply|submit|mark|change|update|move|delete|remove|schedule|book|cancel|withdraw';
const WRITE_EN = [
  new RegExp(`^(please\\s+)?(${ACT_VERBS})\\b(?!\\s+on\\b)`),
  new RegExp(`\\b(can|could|would|will) you (please )?(${ACT_VERBS}|contact|text|call)\\b`),
  new RegExp(`\\b(${ACT_VERBS})\\b.*\\b(for me|on my behalf)\\b`),
];
const WRITE_HE = ['תשלח', 'שלח', 'תשלחי', 'שלחי', 'תכתוב', 'כתוב', 'תכתבי', 'תגיש', 'הגש', 'תגישי', 'תעדכן', 'עדכן', 'תעדכני', 'תסמן', 'סמן', 'תסמני', 'תמחק', 'מחק', 'תמחקי', 'תקבע', 'קבע', 'תקבעי', 'תבטל', 'בטל', 'תבטלי', 'תעביר', 'העבר', 'תודיע', 'תשיב', 'תפנה', 'בשבילי'];

/** Advice or a prediction: the records say what happened, never what to do or what will happen. */
const ADVICE_EN = /\b(should i|will i (get|be)|am i (likely|going to get)|chances?|odds|best (job|fit|option|one|for me)|is best|recommend|advice|advise|how much (should|to) ask|worth applying|good fit for me)\b/;
const ADVICE_HE = ['כדאי', 'הסיכוי', 'סיכוי', 'הסיכויים', 'סיכויים', 'תמליץ', 'תמליצי', 'המלצה', 'אקבל', 'עדיף', 'הכי טובה', 'הכי טוב', 'הכי מתאימה', 'הכי מתאים'];

/** Arrangements a question names, as Job.workplace stores them. */
const WORKPLACE_EN: { re: RegExp; value: 'REMOTE' | 'HYBRID' | 'ONSITE' }[] = [
  { re: /\bhybrid\b/, value: 'HYBRID' },
  { re: /\b(remote|remotely|work from home|from home|wfh)\b/, value: 'REMOTE' },
  { re: /\b(on-?site|in the office|in person|in-person)\b/, value: 'ONSITE' },
];
const WORKPLACE_HE: { words: readonly string[]; value: 'REMOTE' | 'HYBRID' | 'ONSITE' }[] = [
  { words: ['היברידי', 'היברידית', 'היברידיות', 'היברידיים', 'היבריד'], value: 'HYBRID' },
  { words: ['מהבית', 'מרחוק', 'ריموט', 'רימוט'], value: 'REMOTE' },
  { words: ['מהמשרד', 'במשרד', 'פרונטלית', 'פרונטלי'], value: 'ONSITE' },
];
const SALARY_EN = /\b(salary|salaries|pay|pays|paying|wage|wages|compensation)\b/;
const SALARY_HE = ['שכר', 'משכורת', 'תשלום', 'משלמות', 'משלמת'];
const SALARY_FIGURE = /(\d[\d,.]*\s*(k|K|אלף)?)|\b(over|above|at least|more than|under|below)\b|מעל|לפחות|יותר מ|פחות מ/;

/*
 * Questions in a language the assistant does not read. Cyrillic and Arabic
 * by their script; Spanish and French by two of their everyday question words
 * and no English or Hebrew ones. The interface being translated into a
 * language is not the same as reading questions in it, and the answer says so.
 */
const CYRILLIC = /[\u0400-\u04ff]/;
const UKRAINIAN_LETTERS = /[їієґ]/i;
const ARABIC = /[\u0600-\u06ff]/;
const SPANISH_WORDS = /(?<![\p{L}])(cuál|cual|qué|estado|solicitud|empleo|trabajo|cuándo|dónde|tengo|entrevista|mi|mis|la|el|de|en)(?![\p{L}])/gu;
const FRENCH_WORDS = /(?<![\p{L}])(quel|quelle|statut|candidature|chez|est-ce|quand|entretien|poste|ma|mon|mes|le|la|de|est)(?![\p{L}])/gu;
const ENGLISH_WORDS = /\b(the|my|what|which|when|who|is|did|do|i|at|to|for|job|jobs|status)\b/g;

const PERIODS: { name: PeriodName; en: RegExp; he: readonly string[] }[] = [
  { name: 'lastWeek', en: /\blast week\b/, he: ['שבוע שעבר', 'בשבוע שעבר', 'השבוע שעבר', 'שבוע הקודם'] },
  { name: 'thisWeek', en: /\bthis week\b/, he: ['השבוע'] },
  { name: 'lastMonth', en: /\blast month\b/, he: ['חודש שעבר', 'בחודש שעבר', 'החודש שעבר'] },
  { name: 'yesterday', en: /\byesterday\b/, he: ['אתמול'] },
  { name: 'today', en: /\btoday\b/, he: ['היום'] },
];

/** "Two weeks", "שבועיים", "10 days", "3 שבועות": a waiting threshold in days. */
const WAIT_EN = /\b(\d{1,3}|a|one|two|three|four|five|six)\s+(day|week|month)s?\b/;
const EN_NUMBERS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const UNIT_EN: Record<string, number> = { day: DAY, week: WEEK, month: MONTH };
const WAIT_HE_FIXED: { word: string; days: number }[] = [
  { word: 'שבועיים', days: 2 * WEEK },
  { word: 'יומיים', days: 2 * DAY },
  { word: 'חודשיים', days: 2 * MONTH },
  { word: 'שבוע', days: WEEK },
  { word: 'חודש', days: MONTH },
];
const WAIT_HE = /(\d{1,3})\s*(ימים|יום|שבועות|חודשים)/;
const UNIT_HE: Record<string, number> = { ימים: DAY, יום: DAY, שבועות: WEEK, חודשים: MONTH };

const PICK_EN = /^\s*(?:the\s+)?(first|second|third|fourth|fifth|1|2|3|4|5)(?:st|nd|rd|th)?(?:\s+one)?\s*[.!?]?\s*$/;
const PICK_EN_WORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const PICK_HE: { word: string; n: number }[] = [
  { word: 'הראשונה', n: 1 },
  { word: 'הראשון', n: 1 },
  { word: 'השנייה', n: 2 },
  { word: 'השניה', n: 2 },
  { word: 'השני', n: 2 },
  { word: 'השלישית', n: 3 },
  { word: 'השלישי', n: 3 },
];

/** Hebrew sector words with the English ones `sectors.ts` and a company name use. */
const SECTOR_HE: Record<string, string> = { בנק: 'bank', בנקאות: 'banking', ביטוח: 'insurance', פינטק: 'fintech', הייטק: 'tech', חינוך: 'education' };
const SECTOR_EN = /\b(bank|banking|insurance|fintech|hospital|school|education)\b/g;
const SECTOR_HE_PHRASES: { phrase: string; word: string }[] = [
  { phrase: 'בית חולים', word: 'hospital' },
  { phrase: 'בבית חולים', word: 'hospital' },
  { phrase: 'בית ספר', word: 'school' },
  { phrase: 'בבית ספר', word: 'school' },
];

/** The words a company's name carries for a sector word: "hospital" finds "Sheba Medical Center". */
export const SECTOR_NAME_WORDS: Readonly<Record<string, readonly string[]>> = {
  bank: ['bank', 'בנק'],
  banking: ['bank', 'בנק'],
  insurance: ['insurance', 'ביטוח'],
  fintech: ['fintech', 'pay', 'payments'],
  tech: ['tech'],
  hospital: ['hospital', 'medical center', 'medical centre', 'בית חולים', 'מרכז רפואי'],
  school: ['school', 'education', 'בית ספר', 'חינוך'],
  education: ['education', 'school', 'חינוך'],
};

const HEBREW = /[\u0590-\u05ff]/;

function countMatches(text: string, re: RegExp): number {
  return [...text.matchAll(re)].length;
}

/** The language of a question the assistant does not read, or null. */
function foreignLanguage(text: string): ForeignLanguage | null {
  if (HEBREW.test(text)) return null;
  if (CYRILLIC.test(text)) return UKRAINIAN_LETTERS.test(text) ? 'uk' : 'ru';
  if (ARABIC.test(text)) return 'ar';
  const english = countMatches(text, ENGLISH_WORDS);
  if (english >= 2) return null;
  if (/[¿¡ñ]/.test(text) || countMatches(text, SPANISH_WORDS) >= 3) return 'es';
  if (/[çœ]|\bqu['’]/.test(text) || countMatches(text, FRENCH_WORDS) >= 3) return 'fr';
  return null;
}

/** Hebrew words with the one-letter prefixes (ו, ה, ב, ל, מ, ש, כ) peeled off, each prefix one at a time. */
export function hebrewStems(word: string): string[] {
  const out = [word];
  let rest = word;
  while (rest.length > 3 && 'והבלמשכ'.includes(rest[0]!)) {
    rest = rest.slice(1);
    out.push(rest);
  }
  return out;
}

function hasHebrewPhrase(text: string, phrases: readonly string[]): boolean {
  const words = text.split(/\s+/);
  return phrases.some((phrase) => {
    if (phrase.includes(' ')) return text.includes(phrase);
    return words.some((w) => hebrewStems(w).includes(phrase) || (phrase.length >= 4 && hebrewStems(w).some((s) => s.startsWith(phrase))));
  });
}

/** The words of a question: lower case, punctuation gone, Latin and Hebrew kept as written. */
export function questionWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.'&\s-]+/gu, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ''))
    .filter((w) => w.length > 0);
}

function waitDaysOf(text: string): number | null {
  const en = WAIT_EN.exec(text);
  if (en) {
    const n = /^\d+$/.test(en[1]!) ? Number(en[1]) : (EN_NUMBERS[en[1]!] ?? 1);
    return n * UNIT_EN[en[2]!]!;
  }
  const he = WAIT_HE.exec(text);
  if (he) return Number(he[1]) * UNIT_HE[he[2]!]!;
  if (!HEBREW.test(text)) return null;
  for (const { word, days } of WAIT_HE_FIXED) if (hasHebrewPhrase(text, [word])) return days;
  return null;
}

/** Read a question. `text` is what the person typed, cut at MAX_QUESTION_CHARS. */
export function parseQuestion(raw: string): ParsedQuestion {
  const text = raw.slice(0, MAX_QUESTION_CHARS).toLowerCase().replace(/[׳'`’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const meetingSoon = hasHebrewPhrase(text, MEETING_HE) && hasHebrewPhrase(text, SOON_HE);
  const intent = INTENT_ORDER.find((i) => INTENT_WORDS[i].en.test(text) || hasHebrewPhrase(text, INTENT_WORDS[i].he) || (i === 'upcoming' && meetingSoon)) ?? null;
  const period = PERIODS.find((p) => p.en.test(text) || hasHebrewPhrase(text, p.he))?.name ?? null;
  // "Last week" names a period, not a waiting threshold of a week.
  const waitDays = intent === 'waiting' || period === null ? waitDaysOf(text) : null;
  const pickEn = PICK_EN.exec(text);
  const pickHe = PICK_HE.find((p) => text === p.word || text === `${p.word}.`);
  const words = questionWords(text);
  const sectorWords = new Set<string>();
  for (const m of text.matchAll(SECTOR_EN)) sectorWords.add(m[1]!);
  for (const w of words) for (const stem of hebrewStems(w)) if (SECTOR_HE[stem]) sectorWords.add(SECTOR_HE[stem]!);
  for (const { phrase, word } of SECTOR_HE_PHRASES) if (text.includes(phrase)) sectorWords.add(word);
  const writeRequest = WRITE_EN.some((re) => re.test(text)) || hasHebrewPhrase(text, WRITE_HE);
  const workplace = WORKPLACE_EN.find((w) => w.re.test(text))?.value ?? WORKPLACE_HE.find((w) => hasHebrewPhrase(text, w.words))?.value ?? null;
  const asksPay = SALARY_EN.test(text) || hasHebrewPhrase(text, SALARY_HE);
  return {
    intent,
    waitDays,
    period,
    refersBack: REFERS_BACK_EN.test(text) || hasHebrewPhrase(text, REFERS_BACK_HE),
    pick: pickEn ? (PICK_EN_WORD[pickEn[1]!] ?? Number(pickEn[1])) : (pickHe?.n ?? null),
    words,
    sectorWords: [...sectorWords],
    writeRequest,
    advice: ADVICE_EN.test(text) || hasHebrewPhrase(text, ADVICE_HE),
    foreign: foreignLanguage(text),
    workplace,
    salary: asksPay ? (SALARY_FIGURE.test(text) ? 'threshold' : 'listed') : null,
  };
}

/** A period as the days it covers, inclusive, in YYYY-MM-DD. A week starts on Sunday in Hebrew, Monday otherwise. */
export function periodDays(period: PeriodName, today: string, weekStartsSunday: boolean): { from: string; to: string } {
  const at = new Date(`${today}T00:00:00Z`);
  const shift = (days: number): string => new Date(at.getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const weekday = at.getUTCDay(); // 0 = Sunday
  const sinceWeekStart = weekStartsSunday ? weekday : (weekday + 6) % 7;
  switch (period) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: shift(-1), to: shift(-1) };
    case 'thisWeek':
      return { from: shift(-sinceWeekStart), to: today };
    case 'lastWeek':
      return { from: shift(-sinceWeekStart - 7), to: shift(-sinceWeekStart - 1) };
    case 'lastMonth': {
      const first = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1));
      const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 0));
      return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
    }
  }
}
