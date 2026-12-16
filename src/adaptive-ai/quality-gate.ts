import { readJsonReply } from '../json-reply';
import { factCheck } from '../resume/fact-check';
import { proseInLanguage } from '../stories/pack';
import { unbackedIn } from '../stories/numbers';
import type { TaskLanguage } from './tasks';

/*
 * Whether an answer stands, before the next engine is asked (ADR 1060).
 * Pure, and built on the validators the product already holds answers to —
 * plus two deterministic structural checks a weak local model needs:
 *
 * - JSON: `json-reply.ts:readJsonReply` (#113) — the repaired reading a
 *   Hebrew reply needs; a reply cut off inside the JSON is its own failure.
 * - Shape: the JSON holds the fields the task asked for, each of the right
 *   type and in range, and a prose field is prose — not a number as a string
 *   (`"fit":"70"`), a nested JSON object, or a run of filler ("……"). A weak
 *   model's reply parses but is the wrong shape; the product's own schemas
 *   catch this later, the gate catches it before a fallback is skipped.
 * - Language: `stories/pack.ts:proseInLanguage` (#113 / ADR 1059) — a reply
 *   asked for in Hebrew and written in English fails.
 * - Numbers: `stories/numbers.ts:unbackedIn` (#114) — a number the evidence
 *   does not state, compared by meaning ($3.5M = three and a half million).
 * - Years: a year in the answer the evidence does not carry. `numbersIn`
 *   reads a bare year as a date, not a quantity, so it never reaches the
 *   number check; an invented "2021" on a story is a fabrication all the
 *   same, so the gate reads years on their own against the evidence.
 * - Evidence: `resume/fact-check.ts:factCheck` (ADR 0020) — a claim about
 *   the past the sources do not back blocks.
 *
 * A failure is a reason to try the next candidate, never a reason to show
 * the answer anyway. What a deterministic gate CANNOT catch — a number kept
 * but its meaning twisted ("rose from 10% to 45%" becomes "a 45% increase"),
 * a score that is in range but senseless (fit 9 for a perfect match) — is
 * held back not here but in routing: an unmeasured local model is never
 * asked (`select.ts`, exclusion `unmeasured`), so only a model whose quality
 * is known from the catalog or a benchmark here ever answers.
 */

export type GateFailure =
  | 'empty'
  | 'json'
  | 'cut-off'
  | 'shape'
  | 'language'
  | 'unbacked-number'
  | 'dropped-number'
  | 'unbacked-year'
  | 'unsupported-claim';

/** A field the reply's JSON must carry, and what makes it valid. */
export type FieldSpec =
  | { type: 'number'; min?: number; max?: number }
  | { type: 'string'; minWords?: number; plain?: boolean };

export interface GateSpec {
  json: boolean;
  language: TaskLanguage;
  /** The evidence the answer may state facts from; null skips the number, year and evidence checks. */
  evidence: string | null;
  /** The JSON fields the task asked for; only read when `json` is true. A field missing, of the wrong type, out of range or holding filler fails the shape check. */
  shape?: Readonly<Record<string, FieldSpec>>;
  /**
   * Numbers the answer must still state, by meaning ("$3.5M; 10%; 45%"). A
   * story that keeps "45%" but drops the "from 10%" turned a rise into "a 45%
   * increase": the twisted meaning shows up as a dropped number.
   */
  keep?: string;
  /** The prompt the model was given: a Latin word it used may appear in a Hebrew answer, and only such a word. */
  source?: string;
}

export interface GateResult {
  pass: boolean;
  failures: GateFailure[];
  /** The numbers and years the evidence does not back, as written. */
  unbacked: string[];
}

/** Every string a JSON value holds, keys aside: the prose a person reads. */
function stringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsOf(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}

/** A string field holds prose, not a number-as-string, a nested JSON object, or a run of filler. */
function isPlainProse(s: string): boolean {
  const t = s.trim();
  if (t.length === 0) return false;
  if (/^[[{]/.test(t)) return false; // starts like a JSON array or object
  if (/[[{]\s*"/.test(t)) return false; // carries a nested JSON object inside it
  if (/([^\p{L}\p{N}\s])\1{3,}/u.test(t)) return false; // a run of four or more of the same filler char ("……", "....")
  const chars = [...t];
  const wordish = chars.filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
  return wordish / chars.length >= 0.5; // mostly letters and digits, not punctuation
}

/** The reply's JSON carries the fields the task asked for, each of the right type and in range. */
function matchesShape(value: unknown, shape: Readonly<Record<string, FieldSpec>>): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  for (const [key, spec] of Object.entries(shape)) {
    const v = obj[key];
    if (spec.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) return false;
      if (spec.min !== undefined && v < spec.min) return false;
      if (spec.max !== undefined && v > spec.max) return false;
    } else {
      if (typeof v !== 'string') return false;
      const words = v.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
      if (words.length < (spec.minWords ?? 1)) return false;
      if (spec.plain && !isPlainProse(v)) return false;
    }
  }
  return true;
}

/** A four-digit year, not glued to a currency sign or another digit, and not a measured quantity. */
const YEAR = /(?<![$€£₪\d.,])\b(?:19|20)\d{2}\b(?!\s*(?:%|k|m|bn|b|x|×)\b)/gi;

function yearsIn(text: string): string[] {
  return text.match(YEAR) ?? [];
}

/** Every year the answer states that the evidence does not. */
function unbackedYears(text: string, evidence: string): string[] {
  const have = new Set(yearsIn(evidence));
  return [...new Set(yearsIn(text).filter((y) => !have.has(y)))];
}

const HEBREW = /\p{Script=Hebrew}/u;
const LATIN = /\p{Script=Latin}/u;
const allIn = (word: string, script: RegExp) => [...word].every((ch) => script.test(ch));

/**
 * Text in the wrong language that `proseInLanguage`'s share test lets through
 * (Phase 1: "המועמד dispose 9 שנות…", Hebrew glued to Vietnamese or Arabic):
 * a letter of a third script anywhere, or in a Hebrew answer a Latin word of
 * three letters or more that the prompt itself did not use, acronyms aside.
 */
function foreignText(prose: readonly string[], language: TaskLanguage, source: string): boolean {
  const own = new Set((source.match(/\p{L}+/gu) ?? []).map((w) => w.toLowerCase()));
  for (const word of prose.flatMap((p) => p.match(/\p{L}+/gu) ?? [])) {
    if (own.has(word.toLowerCase())) continue;
    if (language === 'he') {
      if (allIn(word, HEBREW)) continue;
      if (allIn(word, LATIN) && (word.length < 3 || word === word.toUpperCase())) continue;
      return true;
    }
    if (!allIn(word, LATIN)) return true;
  }
  return false;
}

export function gateReply(text: string, spec: GateSpec): GateResult {
  if (text.trim().length === 0) return { pass: false, failures: ['empty'], unbacked: [] };
  const failures: GateFailure[] = [];
  let prose: string[] = [text];
  if (spec.json) {
    const read = readJsonReply(text);
    if (!read.ok) return { pass: false, failures: [read.cutOff ? 'cut-off' : 'json'], unbacked: [] };
    if (spec.shape && !matchesShape(read.value, spec.shape)) failures.push('shape');
    prose = stringsOf(read.value);
  }
  if (!proseInLanguage(prose, spec.language) || foreignText(prose, spec.language, `${spec.source ?? ''}\n${spec.evidence ?? ''}`)) failures.push('language');
  if (spec.keep && unbackedIn(spec.keep, prose.join('\n')).length > 0) failures.push('dropped-number');
  const unbacked: string[] = [];
  if (spec.evidence !== null) {
    const joined = prose.join('\n');
    const numbers = unbackedIn(joined, spec.evidence);
    if (numbers.length > 0) {
      unbacked.push(...numbers);
      failures.push('unbacked-number');
    }
    const years = unbackedYears(joined, spec.evidence);
    if (years.length > 0) {
      unbacked.push(...years);
      failures.push('unbacked-year');
    }
    if (factCheck({ text: joined, sources: [spec.evidence] }).verdict === 'block') failures.push('unsupported-claim');
  }
  return { pass: failures.length === 0, failures, unbacked };
}
