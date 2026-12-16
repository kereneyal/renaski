/*
 * Deterministic grounding for a SpeakApp debrief draft (pure, no I/O).
 *
 * The model reads a transcript that a speech recogniser wrote, so names are
 * misheard, and it reads Career Master facts, so dates leak onto the wrong
 * employer. These checks hold its answer to the transcript and to what the
 * app already knows about the interview, in code rather than in the prompt:
 * a line that states a date, a duration, a weekday or a figure the transcript
 * never carries is dropped, never repaired by guessing.
 */

export interface InterviewContext {
  companyName?: string | null;
  /** When the interview took place; "tomorrow" and "Wednesday" are read from it. */
  interviewDate?: Date | null;
  interviewers?: string | null;
  /** The person's own employers (Career Master), spelled as they are on the record. */
  employers?: readonly string[];
  /** Where the person works now, per Career Master. */
  currentEmployer?: string | null;
}

// ── names ─────────────────────────────────────────────────────────────────

const VOWELS = /[aeiouy]/g;
/** A name's consonants: what a recogniser keeps when it mishears the vowels. */
export function skeleton(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, '').replace(VOWELS, '');
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

function sameSound(a: string, b: string): boolean {
  const sa = skeleton(a);
  const sb = skeleton(b);
  if (sa.length < 2 || sb.length < 2) return false;
  if (sa === sb) return true;
  return Math.min(sa.length, sb.length) >= 4 && editDistance(sa, sb) <= 1;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replace a recogniser's spelling of the company ("Brightway", "Deal") with the
 * name on the round. Only a capitalised word in the middle of a sentence that
 * the transcript itself spells that way, never one of the person's own
 * employers or an interviewer, is touched; Hebrew and everything else stay.
 */
export function normalizeCompanyName(text: string, transcript: string, context: InterviewContext): string {
  const company = context.companyName?.trim();
  if (!company) return text;
  const short = company.split(/\s+/)[0]!;
  if (short.length < 3) return text;
  const protectedNames = new Set(
    [...(context.employers ?? []), ...(context.interviewers?.split(/[,;&]|\band\b/i) ?? []), company, short]
      .flatMap((n) => [n.trim().toLowerCase(), ...n.trim().toLowerCase().split(/\s+/)])
      .filter(Boolean),
  );
  return text.replace(/([^.!?\n]\s|[(\["“'])([A-Z][A-Za-z0-9]{2,})(?![A-Za-z0-9])/g, (whole, lead: string, token: string) => {
    if (protectedNames.has(token.toLowerCase())) return whole;
    if (!sameSound(token, short)) return whole;
    const inTranscript = new RegExp(`(?<=[a-z,;:)]\\s)${escapeRe(token)}(?![A-Za-z0-9])`).test(transcript);
    return inTranscript ? `${lead}${short}` : whole;
  });
}

// ── numbers, dates, durations ────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, hundred: 100, thousand: 1000, half: 0.5,
};

/** Every number the support text states, digits or English words. */
export function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) out.add(m[0].replace(/,/g, ''));
  for (const m of text.toLowerCase().matchAll(/[a-z]+/g)) {
    const n = NUMBER_WORDS[m[0]];
    if (n !== undefined) out.add(String(n));
  }
  return out;
}

const UNIT = '(?:months?|years?|yrs?|weeks?|days?|minutes?|mins?|hours?|חודש\\p{L}*|שנ\\p{L}*|שבוע\\p{L}*|ימים|דקות|שעות)';
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;
const DURATION = new RegExp(`(\\d+(?:[.,]\\d+)?)(?:\\s*[-–]\\s*(\\d+(?:[.,]\\d+)?))?\\s*\\+?\\s*${UNIT}`, 'giu');
const ANY_NUMBER = /\d[\d,]*(?:\.\d+)?/g;

/** The dates and durations a line states ("2021", "16-18 months", "30 minutes"). */
function temporalFigures(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(YEAR)) out.push(m[0]);
  for (const m of line.matchAll(DURATION)) {
    out.push(m[1]!.replace(',', '.'));
    if (m[2]) out.push(m[2].replace(',', '.'));
  }
  return out;
}

/** Every number a line states, for the lines where a figure is the point (terms). */
function allFigures(line: string): string[] {
  return [...line.matchAll(ANY_NUMBER)].map((m) => m[0].replace(/,/g, ''));
}

/** The figures of a line that the support never states. */
export function ungroundedFigures(line: string, support: string, mode: 'temporal' | 'all' = 'temporal'): string[] {
  const have = numbersIn(support);
  const figures = mode === 'all' ? allFigures(line) : temporalFigures(line);
  return figures.filter((f) => !have.has(f) && !have.has(String(Number(f))));
}

// ── weekdays and relative days ───────────────────────────────────────────

const WEEKDAYS_EN = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAYS_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/** Weekdays a line names, as indexes 0 (Sunday) to 6. */
export function weekdaysIn(text: string): Set<number> {
  const out = new Set<number>();
  const lower = text.toLowerCase();
  WEEKDAYS_EN.forEach((d, i) => { if (new RegExp(`\\b${d}\\b`).test(lower)) out.add(i); });
  WEEKDAYS_HE.forEach((d, i) => { if (new RegExp(`(?<![\\p{L}])[בל]?יום\\s+${d}(?![\\p{L}])`, 'u').test(text)) out.add(i); });
  return out;
}

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

/**
 * Write the calendar date after a relative day: "tomorrow" becomes "tomorrow
 * (2026-11-17)", "Wednesday" the first Wednesday after the interview. A word
 * the line does not carry is never added.
 */
export function resolveRelativeDates(line: string, interviewDate: Date | null | undefined): string {
  if (!interviewDate || Number.isNaN(interviewDate.getTime())) return line;
  const base = new Date(Date.UTC(interviewDate.getUTCFullYear(), interviewDate.getUTCMonth(), interviewDate.getUTCDate()));
  let out = line;
  const tag = (re: RegExp, date: Date): void => {
    out = out.replace(re, (w) => `${w} (${iso(date)})`);
  };
  tag(/\btomorrow\b/i, addDays(base, 1));
  tag(/(?<![\p{L}])מחר(?![\p{L}])/u, addDays(base, 1));
  tag(/\btoday\b/i, base);
  tag(/(?<![\p{L}])היום(?![\p{L}])/u, base);
  WEEKDAYS_EN.forEach((name, i) => {
    const ahead = ((i - base.getUTCDay() + 7) % 7) || 7;
    tag(new RegExp(`\\b${name}\\b(?!\\s*\\()`, 'i'), addDays(base, ahead));
  });
  WEEKDAYS_HE.forEach((name, i) => {
    const ahead = ((i - base.getUTCDay() + 7) % 7) || 7;
    tag(new RegExp(`(?<![\\p{L}])[בל]?יום\\s+${name}(?![\\p{L}])(?!\\s*\\()`, 'u'), addDays(base, ahead));
  });
  return out;
}

// ── claims about the process ─────────────────────────────────────────────

const ADVANCEMENT = /(?:proceed(?:ing|s)?|advanc(?:e|es|ed|ing)|mov(?:e|es|ed|ing)|go(?:ing)?|progress(?:ing)?)\s+(?:on\s+)?(?:forward\s+)?to\s+(?:the\s+)?next\s+(?:round|stage|step)|עובר(?:ת)?\s+לשלב\s+הבא|מתקדם(?:ת)?\s+לשלב\s+הבא/i;
const CONFIRMED = /(?:move\s+you\s+forward|moving\s+you\s+forward|invite\s+you\s+to\s+(?:the\s+)?next|advance\s+you|you(?:'ve|\s+have)\s+(?:passed|advanced)|you\s+are\s+through|congratulations|we(?:'d|\s+would)\s+like\s+to\s+(?:move|invite|proceed)|עוברים\s+לשלב\s+הבא|מקדמים\s+אותך|מזמינים\s+אותך\s+לשלב)/i;

/** A line that says the candidate advances when the transcript never says they do. */
export function unconfirmedAdvancement(line: string, transcript: string): boolean {
  return ADVANCEMENT.test(line) && !CONFIRMED.test(transcript);
}

// ── private life ─────────────────────────────────────────────────────────

const PERSONAL_LIFE = /\b(?:burn-?out|hobby|hobbies|marathon|running|jogging|gym|sports?|workout|fitness|yoga|surfing|cycling)\b|(?:^|[^\p{L}])(?:שחיקה|תחביב\p{L}*|ספורט|ריצה|מרתון|כושר|גלישה|רכיבה)(?![\p{L}])/iu;

/** A risk or a lesson built on the person's hobbies, sport or private life. */
export function isPersonalLifeInference(text: string, quote?: string): boolean {
  return PERSONAL_LIFE.test(text) || (Boolean(quote) && PERSONAL_LIFE.test(quote!));
}

// ── the transcript itself ────────────────────────────────────────────────

/** Whether the transcript marks who speaks ("Speaker 1:", "דובר 2:"). */
export function hasSpeakerLabels(transcript: string): boolean {
  return /(?:^|\n)\s*\[?(?:speaker|דובר(?:ת)?|interviewer|candidate|recruiter|מראיין|מועמד)[^\n:]{0,20}\]?\s*[:：]/i.test(transcript);
}

// ── ISO dates: the code resolves days, the model never computes them ─────

const ISO_DATE = /(?<!\d)(20\d{2})-(\d{2})-(\d{2})(?!\d)/g;
const REL_TOKEN = /\b(tomorrow|today|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|(?<![\p{L}])(מחר|היום)(?![\p{L}])|(?<![\p{L}])[בל]?יום\s+(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)(?![\p{L}])/giu;

const baseDay = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** The relative days a text names, as words in order of appearance. */
export function relativeWordsIn(text: string): string[] {
  return [...text.matchAll(REL_TOKEN)].map((m) => m[0].trim());
}

/** The calendar days those relative words fall on, counted from the interview day. */
export function relativeDatesIn(text: string, interviewDate: Date | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!interviewDate || Number.isNaN(interviewDate.getTime())) return out;
  const base = baseDay(interviewDate);
  for (const m of text.matchAll(REL_TOKEN)) {
    const en = m[1]?.toLowerCase();
    const he = m[2];
    const heDay = m[3];
    if (en === 'tomorrow' || he === 'מחר') out.add(iso(addDays(base, 1)));
    else if (en === 'today' || he === 'היום') out.add(iso(base));
    else {
      const idx = en ? WEEKDAYS_EN.indexOf(en) : heDay ? WEEKDAYS_HE.indexOf(heDay) : -1;
      if (idx >= 0) out.add(iso(addDays(base, ((idx - base.getUTCDay() + 7) % 7) || 7)));
    }
  }
  return out;
}

/**
 * ISO dates the model wrote itself. One that is not the interview day, not in
 * the transcript and not what a spoken relative day resolves to is removed;
 * and when the line carries a relative day the code writes the date itself,
 * so the model's own are dropped. A line never keeps two dates that disagree.
 */
export function reconcileIsoDates(line: string, transcript: string, context: InterviewContext): string {
  if (!ISO_DATE.test(line)) { ISO_DATE.lastIndex = 0; return line; }
  ISO_DATE.lastIndex = 0;
  const allowed = new Set<string>([...transcript.matchAll(ISO_DATE)].map((m) => m[0]));
  if (context.interviewDate && !Number.isNaN(context.interviewDate.getTime())) {
    allowed.add(iso(context.interviewDate));
    for (const d of relativeDatesIn(transcript, context.interviewDate)) allowed.add(d);
  }
  const lineHasRelative = relativeWordsIn(line).length > 0;
  return line
    .replace(ISO_DATE, (m) => (lineHasRelative || !allowed.has(m) ? '' : m))
    .replace(/\s*=\s*(?=[,;)\]]|$)/g, '')
    .replace(/\s+(?:or|and|או)\s*(?=[,;).\]]|$)/gi, '')
    .replace(/\b(?:by|until|on|before)\s*(?=[,;).\]]|$)/gi, '')
    .replace(/(?<![\p{L}])[בל]-(?=\s|[,;).]|$)/gu, '')
    .replace(/\s+(?:או)\s*(?=[,;).]|$)/g, '')
    .replace(/\(\s*[\/,;]*\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,;.)])/g, '$1')
    .trim();
}

// ── a figure belongs to the thing it was said about ──────────────────────

const GENERIC = new Set([
  'interview', 'interviews', 'call', 'meeting', 'round', 'stage', 'step', 'next', 'minutes', 'minute', 'mins', 'hour', 'hours',
  'year', 'years', 'month', 'months', 'week', 'weeks', 'day', 'days', 'with', 'that', 'this', 'from', 'will', 'have', 'candidate',
  'recruiter', 'interviewer', 'about', 'focus', 'proposed', 'confirmed', 'conditional', 'owner', 'null', 'expected', 'date',
  'confidence', 'ils', 'usd', 'nis', 'eur', 'per', 'plus', 'total', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
]);

const stem = (w: string): string => w.toLowerCase().slice(0, 4);

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^\s*(?:speaker\s*\d+|דובר(?:ת)?\s*\d*)\s*:\s*/i, '').trim())
    .filter(Boolean);
}

/** The names (capitalised words) a line puts just before each mention of a figure, one list per mention. */
function entitiesBefore(line: string, figure: string, ignore: readonly string[]): string[][] {
  const body = line.replace(/^\s*[-•*]\s*/, '');
  const tokens = [...body.matchAll(/[\p{L}\p{N}][\p{L}\p{N}.,'’]*/gu)].map((m) => m[0]);
  const lists: string[][] = [];
  tokens.forEach((tok, at) => {
    if (tok.replace(/,/g, '') !== figure && tok.replace(/[^\d.]/g, '') !== figure) return;
    const names: string[] = [];
    for (let i = Math.max(1, at - 5); i < at; i++) {
      const t = tokens[i]!.replace(/[^\p{L}\p{N}]/gu, '');
      if (t.length < 3 || !/^\p{Lu}/u.test(t) || GENERIC.has(t.toLowerCase()) || ignore.some((n) => sameSound(t, n))) continue;
      names.push(t);
    }
    lists.push(names);
  });
  return lists;
}

/**
 * Whether a figure the transcript does state was stated about what the line
 * says it is about: every mention of it in the line must sit after names that
 * the transcript puts in the same sentence (or the one before). A
 * conservative check, not proof of meaning.
 */
function figureBelongs(line: string, figure: string, sentences: readonly string[], ignore: readonly string[]): boolean {
  const homes = sentences.flatMap((s, i) => (numbersIn(s).has(figure) ? [i] : []));
  if (homes.length === 0) return true; // stated only in the interview's own context (its date)
  return entitiesBefore(line, figure, ignore).every((entities) =>
    entities.length === 0 || homes.some((i) => {
      const scope = `${sentences[i - 1] ?? ''} ${sentences[i]}`.toLowerCase();
      return entities.every((e) => scope.includes(stem(e)));
    }));
}

const DURATION_G = new RegExp(`(\\d+(?:[.,]\\d+)?)(?:\\s*[-–]\\s*(\\d+(?:[.,]\\d+)?))?\\s*\\+?\\s*${UNIT}`, 'giu');
const WORD = /[\p{L}\p{N}]+/gu;
/** Words that say what a duration is a duration of; filler and structure words say nothing. */
const FILLER = new Set(['final', 'last', 'with', 'about', 'around', 'than', 'more', 'less', 'over', 'under', 'they', 'then', 'there', 'their', 'also', 'both', 'each', 'only', 'were', 'been', 'being', 'which', 'would', 'could', 'should', 'while', 'where', 'since', 'stage', 'intro', 'minimum', 'maximum', 'total', 'approx', 'approximately', 'roughly', 'candidate', 'full', 'process', 'takes', 'took', 'lasts', 'lasted', 'long', 'short']);

const hasStem = (haystack: string, word: string): boolean => {
  const w = word.toLowerCase();
  const key = w.slice(0, Math.min(5, w.length));
  return haystack.split(/[^\p{L}\p{N}]+/u).some((t) => t.length > 0 && t.toLowerCase().startsWith(key));
};

/** The words in the same clause that sit just before a duration, i.e. what it is the duration of. */
function subjectBefore(line: string, at: number): string[] {
  const clause = line.slice(0, at).split(/[:;.\n]/).pop() ?? '';
  const words = (clause.match(WORD) ?? []).slice(-6);
  return words.filter((w) => w.length >= 4 && !/^\d/.test(w) && !GENERIC.has(w.toLowerCase()) && !FILLER.has(w.toLowerCase()));
}

/**
 * A duration ("30 min", "6–12 months") must be the transcript's own duration of
 * the same thing: the sentence that states the number (or the one before) must
 * hold at least half of the words the line puts before it, and a range needs
 * both ends in one sentence. A number that happens to be elsewhere in the
 * transcript supports nothing.
 */
function durationsNotBacked(line: string, sentences: readonly string[]): string[] {
  const bad: string[] = [];
  for (const m of line.matchAll(DURATION_G)) {
    const first = m[1]!.replace(',', '.');
    const second = m[2]?.replace(',', '.');
    const homesOf = (n: string): number[] => sentences.flatMap((s, i) => (numbersIn(s).has(n) || numbersIn(s).has(String(Number(n))) ? [i] : []));
    const subject = subjectBefore(line, m.index ?? 0);
    const supported = (n: string, others?: string): boolean => {
      const homes = homesOf(n);
      if (homes.length === 0) return false;
      return homes.some((i) => {
        const scope = `${sentences[i - 1] ?? ''} ${sentences[i]}`;
        if (others && !numbersIn(sentences[i]!).has(others) && !numbersIn(sentences[i]!).has(String(Number(others)))) return false;
        // One stray word before a duration ("provided 17 years") says too little to hold it to; two or more name what it is of.
        if (subject.length < 2) return true;
        return subject.filter((w) => hasStem(scope, w)).length >= Math.ceil(subject.length / 2);
      });
    };
    if (!supported(first, second)) bad.push(first);
    else if (second && !supported(second, first)) bad.push(second);
  }
  return bad;
}

/** `ungroundedFigures`, and a figure the transcript states about something else counts as unbacked. */
export function ungroundedFiguresInContext(line: string, support: string, mode: 'temporal' | 'all' = 'temporal', ignore: readonly string[] = []): string[] {
  const missing = ungroundedFigures(line, support, mode);
  const sentences = splitSentences(support);
  const seen = new Set(missing);
  // A duration is held to what it is the duration of; every figure also to the names put before it.
  for (const f of durationsNotBacked(line, sentences)) if (!seen.has(f)) { missing.push(f); seen.add(f); }
  const figures = mode === 'all' ? allFigures(line) : temporalFigures(line);
  for (const raw of figures) {
    const f = String(Number(raw));
    if (seen.has(raw) || seen.has(f)) continue;
    const key = numbersIn(support).has(raw) ? raw : f;
    if (!figureBelongs(line, key, sentences, ignore)) { missing.push(raw); seen.add(raw); }
  }
  return missing;
}

// ── what the other side felt or meant needs words that say so ───────────

const ROLE_EN = '(?:interviewer|recruiter|hiring manager|the manager|she|he)';
const VERB_EN = '(?:said|noted|liked|reacted|suggested|felt|thought|noticed|accepted|expressed|signall?ed|indicated|worried|seemed|appeared|doubted|concerned|probed|challenged|pushed back|satisfied|impressed|was impressed|were impressed|saw|believed|wanted|decided|committed|promised)';
const ROLE_HE = '(?:המראיינ(?:ת)?|המראיין|המגייס(?:ת)?|מנהל(?:ת)? (?:ה)?(?:גיוס|ראיון)|היא|הוא)';
const VERB_HE = '(?:אמר(?:ה)?|ציין|ציינה|הגיב(?:ה)?|התרשם|התרשמה|חשש|חששה|הביע(?:ה)?|קיבל(?:ה)?|הסכים|הסכימה|דיווח(?:ה)?|הרגיש(?:ה)?|שם(?:ה)? לב|התחייב(?:ה)?|החליט(?:ה)?)';
const REACTION = new RegExp(`\\b${ROLE_EN}\\b[^.\\n]{0,70}\\b${VERB_EN}\\b|\\b(?:without|didn't|did not)\\s+(?:probing|probe|challeng\\w+|pushing back)\\b|\\baccepted the\\b|(?<![\\p{L}])${ROLE_HE}(?![\\p{L}])[^.\\n]{0,50}(?<![\\p{L}])${VERB_HE}(?![\\p{L}])`, 'iu');

/** A statement about how the interviewer or recruiter reacted, felt or decided. */
export function claimsReaction(text: string): boolean {
  return REACTION.test(text);
}

const QUOTED = /[“"״«]([^“”"״«»]{8,400})[”"״»]/g;
function normQuote(s: string): string {
  return s.replace(/״/g, '"').replace(/׳/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}
/** Excerpts in quotation marks that really are in the transcript (one cut off with "…" counts if what is left is). */
export function verbatimQuotesIn(line: string, transcript: string): string[] {
  const hay = normQuote(transcript);
  // A quote cut short with an ellipsis is still an excerpt: its beginning has to be the transcript's own words.
  return [...line.matchAll(QUOTED)]
    .map((m) => m[1]!.replace(/(?:…|\.{3})\s*$/, '').trim())
    .filter((q) => q.length >= 8 && hay.includes(normQuote(q)));
}

const CONCERN = /\b(?:concern(?:ed|s)?|worr(?:y|ied|ies)|doubts?|reservations?|hesitan\w+)\b[^.;\n]{0,25}?\b(?:about|regarding|over|around|that|with|on)\b\s+([^.;\n]{3,140})|(?<![\p{L}])(?:חשש(?:ה|ות)?|הסתייגות|דאגה)(?![\p{L}])[^.;\n]{0,20}?(?:מ|לגבי|בנוגע|על)\s*([^.;\n]{3,100})/iu;

const TOPIC_END = /\b(?:but|and|while|although|though|however|yet|because|so|which|that)\b|[(\[—–:;,"“״«]|(?:אבל|אך|ו|בעוד|למרות)(?=\s)/iu;

/** The words that name what a concern is about, cut where the claim moves on or a quotation begins. */
function concernTopic(text: string): string[] {
  const m = CONCERN.exec(text.replace(QUOTED, ' '));
  if (!m) return [];
  const raw = (m[1] ?? m[2] ?? '').trim();
  const cut = raw.search(TOPIC_END);
  const phrase = cut > 0 ? raw.slice(0, cut) : cut === 0 ? '' : raw;
  return (phrase.match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !GENERIC.has(w.toLowerCase()) && !FILLER.has(w.toLowerCase()));
}

/**
 * "Concerned about X" when the evidence never touches X. The topic is read from
 * the claim's own words outside any quotation, and only up to where the claim
 * moves on ("…compensation mismatch, but confirmed alignment"): a word the
 * claim shares with its own quote cannot vouch for it. Conservative: only a
 * stated concern is checked, and a vague quote ("the conversation might be a
 * blocker") does not carry a specific one ("role-level mismatch").
 */
export function unsupportedConcern(text: string, quote?: string): boolean {
  if (!CONCERN.test(text.replace(QUOTED, ' '))) return false;
  const topic = concernTopic(text);
  if (topic.length === 0) return false;
  if (!quote) return true;
  return !topic.some((w) => hasStem(quote, w));
}

export const SPEAKER_ROLE = /\b(?:interviewer|recruiter|hiring manager)\b|(?<![\p{L}])(?:המראיינ(?:ת)?|המראיין|המגייס(?:ת)?|מנהל(?:ת)? (?:ה)?(?:גיוס|ראיון))(?![\p{L}])/iu;
const UNLABELLED = { en: ' [speaker not labelled in transcript]', he: ' [דובר לא מסומן בתמלול]' };

/** A line that names who spoke, in a transcript that does not say: the doubt is written on the line. */
export function markUnlabelledSpeaker(line: string): string {
  if (!SPEAKER_ROLE.test(line) || /\[(?:speaker not labelled|דובר לא מסומן)/.test(line)) return line;
  return line + (/[֐-׿]/.test(line) ? UNLABELLED.he : UNLABELLED.en);
}

// ── who the candidate works for now ──────────────────────────────────────

const CURRENT_EN = /\b(currently\s+(?:at|with|in)|current\s+(?:role|employer|position|job|company)(?:\s+is)?(?:\s+(?:at|with))?|now\s+(?:at|with)|works?\s+(?:now\s+)?at)\s+((?:The\s+)?[A-Z][\w.]*(?:\s+[A-Z][\w.]*){0,2})/g;
const CURRENT_HE = /(כרגע|כיום|עובד(?:ת)?\s+כיום|נוכחי(?:ת)?)\s+ב-?\s*((?:The\s+)?[A-Z][\w.]*(?:\s+[A-Z][\w.]*){0,2})/g;

const DIGIT_WORDS: Record<string, string> = { '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine' };

/** How a name is said aloud: digits as words, the article gone ("The7ers" → "fiveers"), so it can be compared with a recogniser's spelling. */
function spoken(name: string): string {
  return name.toLowerCase().replace(/\d/g, (d) => DIGIT_WORDS[d]!).replace(/^the\s*/, '').replace(/[^a-z]/g, '');
}

/** Whether a name in the transcript could be the recogniser's spelling of the employer ("Brightpay" for "The7ers"). */
export function soundsLikeEmployer(heard: string, employer: string): boolean {
  const h = spoken(heard);
  const e = spoken(employer);
  if (h.length < 4 || e.length < 4 || h === e) return false;
  const sh = skeleton(h);
  const se = skeleton(e);
  return sh.length >= 3 && se.length >= 3 && editDistance(sh, se) <= 1;
}

/**
 * The person's current employer, as Career Master has it, wherever a text
 * names it as a recogniser heard it. A known past employer named in a
 * "currently at X" phrase becomes the current one; a name that is not among
 * the person's employers but sounds like the current one is replaced
 * everywhere it stands. The first replacement carries the transcript's own
 * word, and quotations are never rewritten.
 */
export function normalizeCurrentEmployer(text: string, context: InterviewContext): string {
  const current = context.currentEmployer?.trim();
  if (!current) return text;
  const known = (context.employers ?? []).map((e) => e.trim().toLowerCase());
  let marked = false;
  const mark = (heard: string): string => {
    if (marked) return current;
    marked = true;
    return `${current} [transcript: ${heard}]`;
  };
  const sounds = (name: string): boolean => !known.includes(name.toLowerCase()) && soundsLikeEmployer(name, current);
  const swap = (whole: string, lead: string, name: string): string => {
    const words = name.replace(/\.$/, '').split(/\s+/);
    // The longest run of words that is an employer: "Acme Payments" before "Acme".
    for (let k = words.length; k >= 1; k--) {
      const n = words.slice(0, k).join(' ');
      if (n.toLowerCase() === current.toLowerCase()) return whole;
      if (known.includes(n.toLowerCase()) || sounds(n)) return `${lead} ${mark(n)}${k < words.length ? ` ${words.slice(k).join(' ')}` : ''}`;
    }
    return whole;
  };
  // Quoted spans are set aside so a verbatim quote is never rewritten.
  const parts = text.split(/([“"״«][^“”"״«»]{3,}[”"״»]|\[transcript: [^\]]+\])/u);
  return parts
    .map((p) => {
      if (/^[“"״«]/u.test(p) || p.startsWith('[transcript:')) return p;
      return p
        .replace(CURRENT_EN, swap)
        .replace(CURRENT_HE, swap)
        // Anywhere else: only a spelling that sounds like the current employer and is nobody else of the person's.
        .replace(/(?<![\p{L}\p{N}]|\[transcript: )((?:The\s+)?[A-Z][\w]{3,})(?![\p{L}\p{N}])/gu, (w: string, name: string) => (sounds(name) && name.toLowerCase() !== current.toLowerCase() ? mark(name) : w));
    })
    .join('');
}

// ── a promise about when someone will be in touch ────────────────────────

const GETTING_BACK = /\b(?:get back to you|contact you|call you|reach out|follow up|let you know|update you|come back to you|be in touch)\b|אחזור|לחזור|תחזור|אתקשר|נחזור|אעדכן|אשלח לך|ניצור קשר/i;
export const SOFT = /\b(?:try|tries|trying|hope|hopefully|attempt|might|may|maybe|possibly|probably)\b|ננסה|אנסה|אשתדל|מקווה|אולי|יכול להיות/i;

export interface Commitment {
  quote: string;
  words: string[];
  soft: boolean;
}

/** Sentences where someone promises to be in touch by a named day: found in the transcript, not in the model's reply. */
export function commitmentsIn(transcript: string): Commitment[] {
  const out: Commitment[] = [];
  for (const sentence of splitSentences(transcript)) {
    const words = relativeWordsIn(sentence);
    if (words.length > 0 && GETTING_BACK.test(sentence)) out.push({ quote: sentence, words, soft: SOFT.test(sentence) });
  }
  return out.slice(0, 3);
}

/** The interview's own calendar day in a zone, as a date at UTC noon, so a late call is not counted into the next day. */
export function localCalendarDay(at: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  return new Date(`${parts}T12:00:00Z`);
}

// ── a calculated figure is not an offer ──────────────────────────────────

const CALC_CUE = /\b(?:divid\w*|close to|about|around|approximately|roughly|basically|equivalent|works? out|comes? (?:to|out))\b|בערך|בקירוב|שווה ערך|מחלק\w*/i;
const OFFER_LABEL = /\b(?:base salary|offered|salary offer|offering|we offer|offer of)\b|שכר בסיס|מציע\w*/i;
const MONEY = /\d{1,3}(?:,\d{3})+|\d{4,}/g;
const CALC_NOTE = ' [approx., calculated in the call; not an offer]';
const CALC_NOTE_HE = ' [בקירוב, חושב בשיחה; לא הצעה]';

/**
 * A figure the transcript presents as the result of a calculation ("let me
 * divide this by 12", "close to 54,000 a month") is not a salary on offer.
 * A line that labels such a figure as the base salary or the offer is relabelled
 * and noted, never promoted; a figure someone states plainly stays as it is.
 */
export function annotateCalculatedCompensation(line: string, transcript: string): string {
  if (!OFFER_LABEL.test(line) || line.includes('not an offer') || line.includes('לא הצעה')) return line;
  const sentences = splitSentences(transcript);
  const calculated = [...line.matchAll(MONEY)].some((m) => {
    const figure = m[0].replace(/,/g, '');
    return sentences.some((sentence, i) => numbersIn(sentence).has(figure) && CALC_CUE.test(`${sentences[i - 1] ?? ''} ${sentence}`) && /\bper month\b|a month|monthly|לחודש|בחודש/i.test(sentence));
  });
  if (!calculated) return line;
  return line.replace(/\bbase salary\b/i, 'Salary range equivalent') + (/[֐-׿]/.test(line) ? CALC_NOTE_HE : CALC_NOTE);
}

const UNSPOKEN_TIMING = /\b(?:by\s+)?(?:the\s+)?(?:end of (?:the )?(?:business )?(?:day|week)|EOD|COB|close of business|noon|midnight)\b|\bעד\s+סוף\s+(?:היום|השבוע)\b/gi;

/** Timing the line adds ("by end of day") that nobody said is removed. */
export function stripUnspokenTiming(line: string, transcript: string): string {
  return line.replace(UNSPOKEN_TIMING, (m) => (transcript.toLowerCase().includes(m.trim().toLowerCase().replace(/^by\s+/, '').replace(/^the\s+/, '')) ? m : '')).replace(/\s{2,}/g, ' ').replace(/\s+([,;.)])/g, '$1').trim();
}

// ── whole sections ───────────────────────────────────────────────────────

export interface GroundingReport {
  droppedLines: number;
}

export interface SectionRule {
  /** The numbers to hold to the transcript: dates and durations, or every figure. */
  figures: 'temporal' | 'all';
  /** Weekdays the line names must be weekdays the transcript names. */
  weekdays?: boolean;
  advancement?: boolean;
  resolveDates?: boolean;
  /** Claims about how the other side reacted need a quoted excerpt; an unlabelled speaker is marked. */
  reactions?: boolean;
}

/**
 * One section, line by line: a line stating a date, duration, figure or
 * weekday the transcript does not carry is dropped. What is left is spelled
 * with the interview's own company name and gets calendar dates.
 */
export function groundSection(text: string, transcript: string, context: InterviewContext, rule: SectionRule): { text: string; dropped: number } {
  if (!text.trim()) return { text, dropped: 0 };
  const support = `${transcript}\n${context.interviewDate ? iso(context.interviewDate) : ''}`;
  const spoken = weekdaysIn(transcript);
  const labelled = hasSpeakerLabels(transcript);
  // Names the recogniser may have misspelled (the company, the person's employers) are not tested against the transcript's spelling.
  const names = [context.companyName ?? '', ...(context.employers ?? [])].flatMap((n) => n.split(/\s+/)).filter((n) => n.length >= 3);
  let dropped = 0;
  const kept: string[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) { kept.push(raw); continue; }
    // The model's own calendar dates are not trusted: the code resolves relative days.
    const dated = reconcileIsoDates(raw, transcript, context);
    const quotes = verbatimQuotesIn(dated, transcript);
    if (ungroundedFiguresInContext(dated, support, rule.figures, names).length > 0) { dropped++; continue; }
    if (rule.weekdays && [...weekdaysIn(dated)].some((d) => !spoken.has(d))) { dropped++; continue; }
    if (rule.advancement && unconfirmedAdvancement(dated, transcript)) { dropped++; continue; }
    if (rule.reactions && claimsReaction(dated) && quotes.length === 0) { dropped++; continue; }
    if (rule.reactions && unsupportedConcern(dated, quotes.join(' ') || undefined)) { dropped++; continue; }
    let line = annotateCalculatedCompensation(stripUnspokenTiming(normalizeCurrentEmployer(normalizeCompanyName(dated, transcript, context), context), transcript), transcript);
    if (rule.resolveDates) line = resolveRelativeDates(line, context.interviewDate);
    if (rule.reactions && !labelled) line = markUnlabelledSpeaker(line);
    kept.push(line);
  }
  return { text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(), dropped };
}
