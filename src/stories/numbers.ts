/*
 * The number check a told story is held to (ADR 1057). Pure. Stricter than
 * `claim-review/model.ts:unbackedNumbers` in what it reads — a number spelled
 * as words ("five engineers", "three and a half million dollars") counts —
 * and looser in how it is written: every mention is normalised to a VALUE in
 * a KIND before it is compared, so "$3.5M", "$3.5 million" and "three and a
 * half million dollars" are one number, "50%" and "fifty percent" are one,
 * "1.2s" and "1,200 milliseconds" are one, "10 → 1" and "from ten to one" say
 * the same two numbers.
 *
 * What normalising never does is change the meaning. A kind is part of the
 * key, and kinds are never crossed:
 * - money carries its currency: $2M is not €2M, and neither is 2M users;
 * - a percent (18%) is not percentage points (18 pp) and not the count 18;
 * - a multiplier (3x, three times, tripled) is not the count 3;
 * - time converts only inside a family that converts exactly — seconds
 *   (ms, s, min, h), days (day, week), months (month, quarter, year) — so
 *   9 months is never 9 years, and 30 days is never a month;
 * - a rate keeps its period: $10k a month is not $10k a year.
 * The one loosening: a claim that says LESS is backed by a statement that
 * says more of the same value — a bare "2 million" by "2M users", "$10k" by
 * "$10k a month". Never the other way round.
 *
 * "One" and "two" alone are left out ("the two teams", "one of the") unless
 * they carry a scale, a unit, a currency, a percent, or stand in a range
 * ("from ten to one"). A bare year is a date, not a number.
 */

type Kind = 'n' | 'pct' | 'pp' | 'mult' | 'money' | 'sec' | 'day' | 'month' | 'byte';

export interface NumberMention {
  /** The value in its kind's base unit: "2M" is 2 000 000, "300ms" is 0.3 (seconds). */
  value: number;
  /** The value as stated, scaled but before a unit converts it: "9 months" is 9. */
  raw: number;
  kind: Kind;
  /** ISO code for money. */
  currency?: string;
  /** The period a rate is stated per ("month", "year"). */
  per?: string;
  text: string;
}

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  // Hebrew, both genders, without a prefix letter.
  שלוש: 3, שלושה: 3, ארבע: 4, ארבעה: 4, חמש: 5, חמישה: 5, שש: 6, שישה: 6, שבע: 7, שבעה: 7, שמונה: 8,
  תשע: 9, תשעה: 9, עשר: 10, עשרה: 10, עשרים: 20, שלושים: 30, ארבעים: 40, חמישים: 50, שישים: 60, שבעים: 70, שמונים: 80, תשעים: 90,
};
const HUNDRED = new Set(['hundred', 'מאה']);
const SCALE_WORDS: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, אלף: 1e3, אלפים: 1e3, מיליון: 1e6, מיליארד: 1e9 };
/** Scales written after digits only: "3.5M", "500k". */
const SCALE_ABBR: Record<string, number> = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 };

const CURRENCY_SIGN: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '₪': 'ILS' };
const CURRENCY_WORD: Record<string, string> = {
  usd: 'USD', dollar: 'USD', dollars: 'USD', eur: 'EUR', euro: 'EUR', euros: 'EUR', gbp: 'GBP', pound: 'GBP', pounds: 'GBP',
  ils: 'ILS', nis: 'ILS', shekel: 'ILS', shekels: 'ILS', 'ש"ח': 'ILS', 'ש״ח': 'ILS', שקל: 'ILS', שקלים: 'ILS', דולר: 'USD', דולרים: 'USD', יורו: 'EUR',
};
const CURRENCY_CODE = new Set(['usd', 'eur', 'gbp', 'ils', 'nis']);

const PERCENT = new Set(['%', 'percent', 'pct', 'אחוז', 'אחוזים']);
const MULT = new Set(['x', '×', 'times', 'fold']);
const MULT_VERB: Record<string, number> = { doubled: 2, tripled: 3, quadrupled: 4 };

/** Units, each in its family's base: seconds, days, months, bytes. */
const UNIT: Record<string, [Kind, number]> = {
  ms: ['sec', 0.001], millisecond: ['sec', 0.001], milliseconds: ['sec', 0.001],
  s: ['sec', 1], sec: ['sec', 1], secs: ['sec', 1], second: ['sec', 1], seconds: ['sec', 1], שניות: ['sec', 1],
  min: ['sec', 60], mins: ['sec', 60], minute: ['sec', 60], minutes: ['sec', 60], דקות: ['sec', 60],
  h: ['sec', 3600], hr: ['sec', 3600], hrs: ['sec', 3600], hour: ['sec', 3600], hours: ['sec', 3600], שעות: ['sec', 3600],
  day: ['day', 1], days: ['day', 1], ימים: ['day', 1], week: ['day', 7], weeks: ['day', 7], wk: ['day', 7], שבועות: ['day', 7],
  month: ['month', 1], months: ['month', 1], חודשים: ['month', 1], quarter: ['month', 3], quarters: ['month', 3],
  year: ['month', 12], years: ['month', 12], yr: ['month', 12], yrs: ['month', 12], שנים: ['month', 12],
  kb: ['byte', 1e3], mb: ['byte', 1e6], gb: ['byte', 1e9], tb: ['byte', 1e12], pb: ['byte', 1e15],
};
/** The period a rate is stated per. */
const PERIOD: Record<string, string> = {
  day: 'day', week: 'week', month: 'month', quarter: 'quarter', year: 'year', hour: 'hour',
  daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year', annually: 'year', annual: 'year', חודש: 'month', שנה: 'year',
};
const PER_WORD = new Set(['per', '/', 'a', 'an', 'each', 'every']);
/** What joins the two ends of a range: "10 → 1", "from ten to one". */
const RANGE = new Set(['to', '→', '-', '–']);

interface Token {
  t: string;
  start: number;
  end: number;
  digit: boolean;
}

const TOKEN = /[$€£₪%×→/–-]|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|[\p{L}\p{M}][\p{L}\p{M}\d]*(?:["״׳][\p{L}]+)?/gu;

function tokenize(text: string): Token[] {
  return [...text.matchAll(TOKEN)].map((m) => ({ t: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length, digit: /^\d/.test(m[0]) }));
}

/** A run of number words from `i`: "three and a half million", "twenty-five", "one point five". */
function wordRun(toks: readonly Token[], i: number): { value: number; end: number; lone: boolean } | null {
  let total = 0;
  let current = 0;
  let words = 0;
  let qualified = false;
  let last = 0;
  let j = i;
  const at = (k: number) => toks[k]?.t ?? '';
  const isNum = (k: number) => at(k) in SMALL || HUNDRED.has(at(k)) || at(k) in SCALE_WORDS;
  for (;;) {
    const w = at(j);
    if (w in SMALL && (words === 0 || last === 0 || (last >= 20 && last % 10 === 0 && SMALL[w]! < 10))) {
      current += SMALL[w]!;
      last = SMALL[w]!;
      words++;
      j++;
    } else if (HUNDRED.has(w) && (words > 0 || j === i)) {
      current = (current || 1) * 100;
      last = 0;
      qualified = true;
      j++;
    } else if (w in SCALE_WORDS && (words > 0 || current > 0)) {
      total += (current || 1) * SCALE_WORDS[w]!;
      current = 0;
      last = 0;
      qualified = true;
      j++;
    } else if ((w === 'a' || w === 'an') && words === 0 && (HUNDRED.has(at(j + 1)) || at(j + 1) in SCALE_WORDS)) {
      current = 1;
      last = 0;
      words++;
      j++;
    } else if (w === 'and' && at(j + 1) === 'a' && at(j + 2) === 'half' && words > 0) {
      current += 0.5;
      qualified = true;
      j += 3;
    } else if (w === 'point' && words > 0 && (SMALL[at(j + 1)] ?? 10) < 10) {
      let d = 0.1;
      j++;
      while ((SMALL[at(j)] ?? 10) < 10) {
        current += SMALL[at(j)]! * d;
        d /= 10;
        j++;
      }
      qualified = true;
    } else if (w === 'and' && words > 0 && last === 0 && isNum(j + 1)) {
      // "a hundred and fifty", "two thousand and five"
      j++;
    } else if (w === '-' && last >= 20 && last % 10 === 0 && (SMALL[at(j + 1)] ?? 10) < 10) {
      // "twenty-five"
      j++;
    } else break;
  }
  if (words === 0) return null;
  const value = total + current;
  return { value, end: j, lone: !qualified && words === 1 && value <= 2 };
}

interface Found extends NumberMention {
  from: number;
  to: number;
  lone: boolean;
}

function readAt(text: string, toks: readonly Token[], i: number): Found | null {
  const at = (k: number) => toks[k]?.t ?? '';
  let j = i;
  let currency: string | undefined = CURRENCY_SIGN[at(j)] ?? (CURRENCY_CODE.has(at(j)) ? CURRENCY_WORD[at(j)] : undefined);
  if (currency) j++;
  let raw: number;
  let lone = false;
  let digits = false;
  const tok = toks[j];
  if (!tok) return null;
  if (tok.digit) {
    // A digit glued to a letter or a dot is part of a name or a version ("p95", "1.2.3").
    if (tok.start > 0 && /[\p{L}\d.,_]/u.test(text[tok.start - 1]!)) return null;
    raw = Number(tok.t.replace(/,/g, ''));
    digits = true;
    j++;
    const s = SCALE_ABBR[at(j)] ?? SCALE_WORDS[at(j)];
    if (s) {
      raw *= s;
      j++;
    }
  } else if (at(j) in MULT_VERB && !currency) {
    return { value: MULT_VERB[at(j)]!, raw: MULT_VERB[at(j)]!, kind: 'mult', text: text.slice(tok.start, tok.end), from: j, to: j + 1, lone: false };
  } else {
    const run = wordRun(toks, j);
    if (!run) return null;
    raw = run.value;
    lone = run.lone;
    j = run.end;
  }
  if (!Number.isFinite(raw)) return null;

  let kind: Kind = 'n';
  let value = raw;
  const w = at(j);
  if (PERCENT.has(w)) {
    kind = 'pct';
    j++;
  } else if (w === 'per' && at(j + 1) === 'cent') {
    kind = 'pct';
    j += 2;
  } else if (w === 'pp' || (w === 'percentage' && /^points?$/.test(at(j + 1))) || (w === 'נקודות' && PERCENT.has(at(j + 1)))) {
    kind = 'pp';
    j += w === 'pp' ? 1 : 2;
  } else if (MULT.has(w) || (w === '-' && at(j + 1) === 'fold')) {
    kind = 'mult';
    j += w === '-' ? 2 : 1;
  } else if (w in CURRENCY_WORD) {
    currency = currency ?? CURRENCY_WORD[w];
    j++;
  } else if (w in UNIT && !currency) {
    const [k, factor] = UNIT[w]!;
    kind = k;
    value = raw * factor;
    j++;
  }
  if (currency && kind === 'n') kind = 'money';
  if (currency && kind !== 'money') currency = undefined;
  if (kind !== 'n' || currency) lone = false;
  // A bare year is a date.
  if (digits && kind === 'n' && raw === Math.trunc(raw) && raw >= 1900 && raw <= 2099 && /^\d{4}$/.test(tok.t)) return null;

  let per: string | undefined;
  if (kind === 'money' || kind === 'n' || kind === 'pct') {
    if (PER_WORD.has(at(j)) && PERIOD[at(j + 1)]) {
      per = PERIOD[at(j + 1)];
      j += 2;
    } else if (PERIOD[at(j)] && /^(daily|weekly|monthly|quarterly|yearly|annually|annual)$/.test(at(j))) {
      per = PERIOD[at(j)];
      j++;
    }
  }
  const end = toks[j - 1]!.end;
  return { value, raw, kind, ...(kind === 'money' ? { currency } : {}), ...(per ? { per } : {}), text: text.slice(toks[i]!.start, end), from: i, to: j, lone };
}

/** Every number a text states, digits and words, normalised. */
export function numbersIn(text: string): NumberMention[] {
  const toks = tokenize(text);
  const found: Found[] = [];
  for (let i = 0; i < toks.length; ) {
    const m = readAt(text, toks, i);
    if (m) {
      found.push(m);
      i = m.to;
    } else i++;
  }
  // "one" and "two" count only inside a range: "from ten to one".
  const kept = found.filter((m, k) => {
    if (!m.lone) return true;
    const before = found[k - 1];
    const after = found[k + 1];
    return (before !== undefined && before.to === m.from - 1 && RANGE.has(toks[before.to]!.t)) || (after !== undefined && after.from === m.to + 1 && RANGE.has(toks[m.to]!.t));
  });
  return kept.map(({ value, raw, kind, currency, per, text: t }) => ({ value, raw, kind, ...(currency ? { currency } : {}), ...(per ? { per } : {}), text: t }));
}

const round = (v: number) => Number(v.toPrecision(10));
const sameAmount = (a: NumberMention, b: NumberMention) => a.kind === b.kind && a.currency === b.currency && round(a.value) === round(b.value);

/** True when the support states this number, in this kind, with this currency and period. */
function backedBy(claim: NumberMention, support: readonly NumberMention[]): boolean {
  return support.some(
    (s) =>
      (sameAmount(s, claim) && (s.per === claim.per || claim.per === undefined)) ||
      // A bare count is the least a text can say: the same amount with a unit or a currency backs it.
      (claim.kind === 'n' && !claim.per && (s.kind === 'n' || s.kind === 'money' || s.kind === 'sec' || s.kind === 'day' || s.kind === 'month' || s.kind === 'byte') && round(s.raw) === round(claim.raw)),
  );
}

/** Every number the text states that the support does not, as the text wrote it. */
export function unbackedIn(text: string, support: string): string[] {
  const have = numbersIn(support);
  return [...new Set(numbersIn(text).filter((n) => !backedBy(n, have)).map((n) => n.text))];
}
