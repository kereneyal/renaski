import { t } from '../i18n/t';
import type { MessageKey } from '../i18n/catalog';

/*
 * Today's greeting: the part of the day in the dashboard's zone and the
 * person's first name. Pure. The name is the one typed on Settings → General,
 * else the first name a resume's header gives, else none: a greeting without
 * a name is better than a wrong one, so a header line that does not read as
 * a person's name is never used.
 */

export type DayPart = 'morning' | 'noon' | 'afternoon' | 'evening';

/** Hours (0–23, in the dashboard's zone) where each part starts; the night belongs to the evening. */
const MORNING_FROM = 5;
const NOON_FROM = 12;
const AFTERNOON_FROM = 14;
const EVENING_FROM = 18;

/** The longest name kept, typed or read; past this it is not a first name. */
export const MAX_NAME_LENGTH = 40;
/** A header line longer than this, or with more words, is a sentence, not a name. */
const MAX_HEADER_LENGTH = 60;
const MAX_NAME_WORDS = 5;

/** Words that open a resume's first line when it is a title, not the person. */
const NOT_A_NAME = new Set([
  'resume', 'résumé', 'cv', 'curriculum', 'vitae', 'profile', 'summary', 'experience', 'contact',
  'קורות', 'חיים', 'резюме', 'curriculum-vitae', 'lebenslauf', 'currículum',
]);

const NAME_WORD = /^[\p{L}][\p{L}\p{M}'’.-]*$/u;

export function dayPart(hour: number): DayPart {
  if (hour >= MORNING_FROM && hour < NOON_FROM) return 'morning';
  if (hour >= NOON_FROM && hour < AFTERNOON_FROM) return 'noon';
  if (hour >= AFTERNOON_FROM && hour < EVENING_FROM) return 'afternoon';
  return 'evening';
}

/** The hour of `at` on the clock of `zone` (an IANA name). */
export function hourIn(at: Date, zone: string): number {
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(at);
  return Number.parseInt(hour, 10) % 24;
}

/** "DANA" → "Dana"; a name written in mixed case or a script without case stays as written. */
function caseOf(word: string): string {
  return word === word.toUpperCase() && word !== word.toLowerCase() ? word.charAt(0) + word.slice(1).toLowerCase() : word;
}

/**
 * The first name in a resume's name line, or null when the line does not read
 * as a person's name: digits, an address, a separator, a title word, a single
 * initial, or too many words.
 */
export function firstNameOf(line: string | null | undefined): string | null {
  const text = (line ?? '').replace(/\s+/g, ' ').trim();
  if (text === '' || text.length > MAX_HEADER_LENGTH) return null;
  const words = text.split(' ');
  if (words.length > MAX_NAME_WORDS) return null;
  if (!words.every((w) => NAME_WORD.test(w))) return null;
  if (words.some((w) => NOT_A_NAME.has(w.toLowerCase()))) return null;
  const first = words[0]!.replace(/\.$/, '');
  if ([...first].length < 2 || first.length > MAX_NAME_LENGTH) return null;
  return caseOf(first);
}

/** A typed name as it is stored: trimmed, spaces collapsed, null when empty or without a letter. */
export function cleanTypedName(typed: string): string | null {
  const text = typed.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim();
  return /\p{L}/u.test(text) ? text : null;
}

/** The typed name wins; then the resume's; else none. */
export function greetingName(typed: string | null, fromResume: string | null): string | null {
  return typed ?? fromResume;
}

const WORDS: Record<DayPart, { named: MessageKey; plain: MessageKey }> = {
  morning: { named: 'today.greeting.morning', plain: 'today.greeting.morningPlain' },
  noon: { named: 'today.greeting.noon', plain: 'today.greeting.noonPlain' },
  afternoon: { named: 'today.greeting.afternoon', plain: 'today.greeting.afternoonPlain' },
  evening: { named: 'today.greeting.evening', plain: 'today.greeting.eveningPlain' },
};

/** "Good morning, Dana", or "Good morning" with no name. */
export function greeting(part: DayPart, name: string | null): string {
  const words = WORDS[part];
  return name ? t(words.named, { name }) : t(words.plain);
}
