import { parseMessage, type MessageNode } from './message.js';

/*
 * The writing guide's rules a test can hold (docs/writing-guide.md): each one
 * names a pattern and the context it is wrong in. Pure; the test runs them
 * over every catalog.
 */

/** A message with its arguments filled by a placeholder, every plural and select branch's words kept, and its tags as their words. */
export function readable(message: string): string {
  const walk = (nodes: MessageNode[]): string =>
    nodes
      .map((n) => {
        if (typeof n === 'string') return n;
        switch (n.kind) {
          case 'arg':
          case 'number':
            return 'X';
          case 'tag':
            return walk(n.children);
          default:
            return Object.values(n.cases).map(walk).join(' ');
        }
      })
      .join('');
  return walk(parseMessage(message));
}

/** The text outside quotations: a quoted literal ("!" as a marker, a button's own label) is not the message's own voice. */
export function outsideQuotes(text: string): string {
  return text.replace(/"[^"]*"|“[^”]*”|«[^»]*»|„[^“”]*[“”]|״[^״]*״|‘[^’]*’|`[^`]*`/g, ' ');
}

/** A rule, the pattern it forbids, and the languages it holds in. */
interface CopyRule {
  id: string;
  why: string;
  pattern: RegExp;
  locales: readonly string[] | 'all';
  /** Keys whose text is the person's own (a letter skeleton) or a literal, not the interface's voice. */
  exempt?: (key: string) => boolean;
}

const LETTER = (key: string): boolean => key.startsWith('contacts.skeleton.');

const COPY_RULES: readonly CopyRule[] = [
  { id: 'ellipsis', why: 'three dots are written as one ellipsis character, "…"', pattern: /\.\.\./u, locales: 'all' },
  { id: 'spaced-hyphen', why: 'a hyphen between two spaces is not a dash: write a comma, a colon, or " — "', pattern: /\S - \S/u, locales: 'all' },
  {
    id: 'exclamation',
    why: 'the interface states things; it does not exclaim (a letter skeleton may greet with one)',
    pattern: /!/u,
    locales: 'all',
    exempt: LETTER,
  },
  {
    id: 'filler-en',
    why: 'no "please", "oops", "click here" or "simply" in English copy: say what to do',
    pattern: /\b(please|oops|click here|simply)\b/iu,
    locales: ['en'],
  },
  {
    id: 'glossary-he',
    why: 'the Hebrew glossary fixes the term: קורות חיים, מכתב מקדים, ליבת קריירה (never "Career Master" in Latin letters)',
    pattern: /רזומה|מכתב נלווה|קו["״]ח|Career Master/u,
    locales: ['he'],
  },
];

/** The rules a message breaks, read in the context the rule names. */
export function brokenRules(locale: string, key: string, message: string): string[] {
  const text = outsideQuotes(readable(message));
  return COPY_RULES.filter(
    (r) => (r.locales === 'all' || r.locales.includes(locale)) && !r.exempt?.(key) && r.pattern.test(text),
  ).map((r) => r.id);
}

/**
 * A translation that is the English word for word, and reads as English: a
 * silent fallback, since the page shows English with no sign it is missing.
 * Names, codes and formats are the same on purpose and carry no English word.
 */
export function readsAsEnglishCopy(english: string, translated: string): boolean {
  if (english !== translated) return false;
  const words = readable(english).match(/[A-Za-z]{3,}/g) ?? [];
  return words.length > 0;
}

/**
 * A Hebrew form that addresses the reader by gender with a slash ("ייבא/י",
 * "את/ה"). The Hebrew voice is impersonal ("אפשר לייבא", "יש לבחור"), which
 * reads naturally to everyone.
 */
export function hebrewSlashForm(message: string): boolean {
  return /[\u05d0-\u05ea]\/(?:י|ת|ה|ים|ות|ית)(?![\u05d0-\u05ea])/u.test(readable(message));
}
