import type { ParseFailure } from './text-utils';

/*
 * A model's JSON reply, read the way a long, non-English reply needs.
 *
 * `extractJson` slices from the first `{` to the last `}` and hands the slice
 * to JSON.parse. That is right for a short English reply and wrong for a long
 * Hebrew one (the interview story pack): Hebrew writes its abbreviations with
 * a straight double quote — מנכ"ל, צה"ל, בע"מ, דו"ח — and a model writing
 * those inside a JSON string leaves the quote unescaped; a 400-word answer
 * also carries raw line breaks. Either one makes the whole reply "malformed
 * JSON", and the identical retry writes the same words again.
 *
 * `readJsonReply` walks the reply once, aware of strings:
 * - it starts at the first `{` and stops where that object closes, so a
 *   markdown fence or a sentence before or after is never read;
 * - it tells a reply cut off inside the JSON (still inside a string, or an
 *   object never closed) from a malformed one, with braces inside strings
 *   not counted — the cut-off one is not worth a retry. A reply the
 *   repairing scan could not close is called cut off only when it also
 *   looks unfinished: a fenced reply that ends in `}` and its closing fence,
 *   or whose quotes close the object when read by JSON's own rule, finished
 *   and is malformed (2026-12-28: a quoted phrase followed by a colon
 *   flipped the scan, and a finished story pack was reported cut off and
 *   never asked again);
 * - a strict JSON.parse of the object comes first: a valid reply is read
 *   exactly as before. Only when that fails is the repaired copy parsed, in
 *   which a quote inside a string that is not followed by `,` `:` `}` `]` or
 *   the end is escaped, a raw control character is escaped, and a trailing
 *   comma before `}` or `]` is dropped. The repair never changes a word.
 */

export type JsonReply = { ok: true; value: unknown; repaired: boolean } | ParseFailure;

const ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };

/** The next character after `from` that is not whitespace, or '' at the end. */
function nextSignificant(text: string, from: number): string {
  for (let i = from; i < text.length; i++) {
    if (!/\s/.test(text[i]!)) return text[i]!;
  }
  return '';
}

/** Drop trailing whitespace and one trailing comma from the output so far. */
function dropTrailingComma(out: string[]): void {
  let i = out.length - 1;
  while (i >= 0 && /^\s+$/.test(out[i]!)) i--;
  if (i >= 0 && out[i] === ',') out.splice(i, 1);
}

interface Scan {
  /** The object as written, from its `{` to its closing `}`. */
  raw: string;
  /** The same object with the repairs applied. */
  repaired: string;
  /** The reply ended before the object closed. */
  cutOff: boolean;
}

const JSON_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);
const VALUE_START = /^(?:["{[\-0-9]|true\b|false\b|null\b)/;

/**
 * Whether a quote inside a string ends it. A quote followed by a letter never
 * does; one followed by `,` does only when a key or a value comes after the
 * comma, or the object or array ends there (a trailing comma); a Hebrew or
 * English word after the comma is prose with a quoted phrase. One followed by
 * `:` always ends it: a colon after a value is a structural mistake and fails
 * rather than being read as prose. Valid JSON always passes, and this only
 * runs on a reply whose strict parse already failed.
 */
function closesString(text: string, i: number): boolean {
  const next = nextSignificant(text, i + 1);
  if (next === '') return true;
  if (next === '}' || next === ']') return true;
  // A colon after a string that is not a key is ambiguous: the string ends and the structure fails, safely.
  if (next === ':') return true;
  if (next === ',') {
    const after = text.slice(i + 1).replace(/^\s*,\s*/, '');
    return VALUE_START.test(after) || after === '' || after.startsWith('}') || after.startsWith(']');
  }
  return false;
}

function scanObject(text: string, start: number): Scan {
  const out: string[] = [];
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escape) {
        if (JSON_ESCAPES.has(ch)) out.push(ch);
        else {
          // An escape JSON does not have ("\'", a backslash before a line break) loses its backslash; the word is kept.
          out.pop();
          out.push(ch < ' ' ? (ESCAPES[ch] ?? '') : ch);
        }
        escape = false;
      } else if (ch === '\\') {
        out.push(ch);
        escape = true;
      } else if (ch === '"') {
        if (closesString(text, i)) {
          out.push(ch);
          inString = false;
        } else {
          out.push('\\"');
        }
      } else if (ch < ' ') {
        out.push(ESCAPES[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
      } else {
        out.push(ch);
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out.push(ch);
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
      out.push(ch);
    } else if (ch === '}' || ch === ']') {
      dropTrailingComma(out);
      stack.pop();
      out.push(ch);
      if (stack.length === 0) return { raw: text.slice(start, i + 1), repaired: out.join(''), cutOff: false };
    } else {
      out.push(ch);
    }
  }
  return { raw: text.slice(start), repaired: out.join(''), cutOff: true };
}

/**
 * Whether the object that opens at `start` closes when every unescaped quote
 * toggles a string, as JSON itself reads quotes. Exact for valid JSON, and
 * still right for a reply whose stray quotes come in pairs.
 */
function closesByJsonQuotes(text: string, start: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if ((ch === '}' || ch === ']') && --depth === 0) return true;
  }
  return false;
}

/** How the reply's text ends: a brace and a closing fence, a bare brace, or anything else. */
type ReplyEnding = 'fence' | 'brace' | 'other';
function replyEnding(text: string): ReplyEnding {
  if (/\}\s*`{3}\s*$/.test(text)) return 'fence';
  if (/\}\s*$/.test(text)) return 'brace';
  return 'other';
}

/**
 * Whether a reply the repairing scan could not close was really cut off.
 * A fenced reply that ends in its object's brace and the closing fence was
 * finished by the model; so was one whose quotes close the object by JSON's
 * rule. Either is malformed, and worth the one retry a cut-off is not.
 */
function reallyCutOff(text: string, start: number): boolean {
  return replyEnding(text) !== 'fence' && !closesByJsonQuotes(text, start);
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : '' };
  }
}

/**
 * Where an object may start. The first `{`; and, only when that brace sits
 * inside a sentence of prose ("Use {placeholders} like this:"), the braces that
 * begin a line after it. A first brace that begins a line, or follows a fence,
 * is the reply's object: if it is malformed the reply fails, and an object
 * nested inside it is never returned as if it were the whole.
 */
function candidateStarts(text: string): number[] {
  const first = text.indexOf('{');
  if (first === -1) return [];
  const before = text.slice(text.lastIndexOf('\n', first - 1) + 1, first).replace(/^\s*`{3}[A-Za-z]*\s*/, '');
  if (before.trim() === '') return [first];
  const out = [first];
  for (const m of text.matchAll(/\n[ \t]*\{/g)) {
    const at = m.index! + m[0].length - 1;
    if (at > first && !out.includes(at)) out.push(at);
    if (out.length === 3) break;
  }
  return out;
}

/** The first JSON object in a model's reply, fenced or not, repaired where a string broke it. */
export function readJsonReply(text: string): JsonReply {
  const starts = candidateStarts(text);
  if (starts.length === 0) return { ok: false, error: 'no JSON object in reply' };
  let failure: ParseFailure = { ok: false, error: 'malformed JSON in reply' };
  for (const start of starts) {
    const scan = scanObject(text, start);
    if (scan.cutOff) {
      failure = reallyCutOff(text, start)
        ? { ok: false, error: 'reply cut off inside the JSON', cutOff: true }
        : { ok: false, error: 'malformed JSON in reply' };
      continue;
    }
    const strict = tryParse(scan.raw);
    if (strict.ok) return { ok: true, value: strict.value, repaired: false };
    const repaired = tryParse(scan.repaired);
    if (repaired.ok) return { ok: true, value: repaired.value, repaired: true };
    failure = { ok: false, error: 'malformed JSON in reply' };
  }
  return failure;
}

export interface ReplyShape {
  replyChars: number;
  /** The reply opens with a markdown fence, or with the object itself, or with prose. */
  opens: 'fence' | 'object' | 'prose';
  /** The first object closed under the repairing scan. */
  closed: boolean;
  /** How the reply's text ends: `fence` or `brace` is a reply the model finished, whatever `closed` says. */
  ending: 'fence' | 'brace' | 'other';
  /** The reader called it cut off (unfinished), not malformed. */
  cutOff: boolean;
  /** Where the strict parse stopped, as an offset into the object, and what kind of character stood there. */
  errorAt?: number;
  errorChar?: 'quote' | 'comma' | 'colon' | 'brace' | 'bracket' | 'newline' | 'digit' | 'hebrew' | 'latin' | 'other';
  /** Whether the repaired copy parses (a reply that needed repair, and got it). */
  repairs: boolean;
}

function charClass(ch: string | undefined): ReplyShape['errorChar'] {
  if (ch === undefined) return undefined;
  if (ch === '"') return 'quote';
  if (ch === ',') return 'comma';
  if (ch === ':') return 'colon';
  if (ch === '{' || ch === '}') return 'brace';
  if (ch === '[' || ch === ']') return 'bracket';
  if (ch === '\n' || ch === '\r') return 'newline';
  if (/\d/.test(ch)) return 'digit';
  if (/[֐-׿]/.test(ch)) return 'hebrew';
  if (/[A-Za-z]/.test(ch)) return 'latin';
  return 'other';
}

/** What a log may say about a reply that did not parse: lengths, offsets and character classes, never a character of it. */
export function replyShape(text: string): ReplyShape {
  const start = text.indexOf('{');
  const head = text.trimStart();
  const opens = head.startsWith('```') ? 'fence' : head.startsWith('{') ? 'object' : 'prose';
  const ending = replyEnding(text);
  if (start === -1) return { replyChars: text.length, opens, closed: false, ending, cutOff: false, repairs: false };
  const scan = scanObject(text, start);
  if (scan.cutOff) return { replyChars: text.length, opens, closed: false, ending, cutOff: reallyCutOff(text, start), repairs: false };
  const strict = tryParse(scan.raw);
  if (strict.ok) return { replyChars: text.length, opens, closed: true, ending, cutOff: false, repairs: false };
  const at = /position (\d+)/.exec(strict.message)?.[1];
  const errorAt = at === undefined ? undefined : Number(at);
  return {
    replyChars: text.length,
    opens,
    closed: true,
    ending,
    cutOff: false,
    ...(errorAt !== undefined && { errorAt, errorChar: charClass(scan.raw[errorAt]) }),
    repairs: tryParse(scan.repaired).ok,
  };
}
