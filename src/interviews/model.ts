import { z } from 'zod';
import { currencyOf, isCurrencyCode, toUsdPerYear, SALARY_PERIODS } from '../currency';

/*
 * Interviews and offers (ADR 1016, spec §7.11). Pure: the shapes, the
 * offer comparison and the one wall-clock conversion the forms need.
 *
 * The rules that matter:
 * - Rounds are free-form: a name the person gives, a kind, when, who.
 *   Preparation, the questions asked, the feedback and the outcome are the
 *   person's own notes.
 * - A STAR story is the person's account of something they did; it links
 *   the verified claims it rests on, and the page shows what the fact gate
 *   reads in its result. A story is preparation, never sent.
 * - An offer comparison is arithmetic on what the person typed: cash a
 *   year in one money (USD, through currency.ts's dated table), the rest
 *   side by side. No model reads an offer.
 */

export const ROUND_KINDS = ['screen', 'technical', 'assignment', 'onsite', 'manager', 'hr', 'references', 'other'] as const;
export type RoundKind = (typeof ROUND_KINDS)[number];

export const ROUND_OUTCOMES = ['pending', 'passed', 'failed', 'withdrawn'] as const;
export type RoundOutcome = (typeof ROUND_OUTCOMES)[number];

export const OFFER_STATUSES = ['open', 'accepted', 'declined', 'expired'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const WORK_MODES = ['remote', 'hybrid', 'onsite'] as const;

const MAX_LINE = 300;
export const MAX_INTERVIEW_NOTE = 8_000;
const MAX_NOTE = MAX_INTERVIEW_NOTE;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const RoundFieldsSchema = z.object({
  name: z.string().trim().min(1).max(MAX_LINE),
  kind: z.enum(ROUND_KINDS),
  scheduledAt: z.date().nullish().transform((v) => v ?? null),
  interviewers: text(MAX_LINE),
  prep: text(MAX_NOTE),
  questionsAsked: text(MAX_NOTE),
  feedback: text(MAX_NOTE),
  // ADR 1047: the reviewed follow-ups, editable like any other note.
  followUps: text(MAX_NOTE),
  outcome: z.enum(ROUND_OUTCOMES).default('pending'),
});
export type RoundFields = z.infer<typeof RoundFieldsSchema>;

/**
 * Add a user-reviewed note to an interview field without replacing what was
 * already there. The caller supplies a short, non-sensitive source label;
 * the full transcript never enters this function.
 */
export function appendInterviewNote(existing: string | null, source: string, note: string): string | null {
  const words = note.trim();
  if (!words) return existing;
  const block = `[${source.trim()}]\n${words}`;
  const combined = existing?.trim() ? `${existing.trim()}\n\n${block}` : block;
  if (combined.length > MAX_INTERVIEW_NOTE) throw new Error('interview note exceeds the local limit');
  return combined;
}

export const StoryFieldsSchema = z.object({
  title: z.string().trim().min(1).max(MAX_LINE),
  situation: text(MAX_NOTE),
  task: text(MAX_NOTE),
  action: text(MAX_NOTE),
  result: text(MAX_NOTE),
  claimIds: z.array(z.number().int().positive()).max(30).default([]),
  // ADR 1057: the conflict, the lessons, what it shows and the Career Master items it rests on.
  challenge: text(MAX_NOTE),
  lessons: text(MAX_NOTE),
  competencies: z.array(z.string().max(40)).max(20).default([]),
  careerItemIds: z.array(z.number().int().positive()).max(30).default([]),
});
export type StoryFields = z.infer<typeof StoryFieldsSchema>;
/** What a caller hands `saveStory`: the ADR 1057 parts may be left out. */
export type StoryInput = z.input<typeof StoryFieldsSchema>;

const money = z
  .number()
  .finite()
  .nonnegative()
  .max(1e12)
  .nullish()
  .transform((v) => v ?? null);

export const OfferFieldsSchema = z.object({
  baseSalary: money,
  currency: z
    .string()
    .trim()
    .default('USD')
    .refine(isCurrencyCode, { message: 'unknown currency' })
    .transform((c) => currencyOf(c)),
  period: z.enum(SALARY_PERIODS).default('year'),
  bonusAnnual: money,
  equity: text(MAX_LINE),
  benefits: text(MAX_NOTE),
  workMode: z.enum(WORK_MODES).nullish().transform((v) => v ?? null),
  startDate: z.date().nullish().transform((v) => v ?? null),
  decisionBy: z.date().nullish().transform((v) => v ?? null),
  notes: text(MAX_NOTE),
  status: z.enum(OFFER_STATUSES).default('open'),
});
export type OfferFields = z.infer<typeof OfferFieldsSchema>;

/** What the comparison reads of an offer: a stored row or a parsed form. */
export interface ComparableOffer {
  baseSalary: number | null;
  currency: string;
  period: string;
  bonusAnnual: number | null;
  status: string;
  decisionBy: Date | null;
}

/** Cash a year, as USD: the base over its period plus the yearly bonus, both in the offer's money. Null when no base was given. */
export function cashUsdPerYear(o: Pick<ComparableOffer, 'baseSalary' | 'currency' | 'period' | 'bonusAnnual'>): number | null {
  const base = toUsdPerYear(o.baseSalary, o.currency, o.period);
  if (base === null) return null;
  return base + (toUsdPerYear(o.bonusAnnual, o.currency, 'year') ?? 0);
}

export interface ComparedOffer<T> {
  offer: T;
  cashUsd: number | null;
  /** The highest cash of the open offers. */
  bestCash: boolean;
  /** Days left to decide, from `today`; null with no date, negative when past. */
  daysToDecide: number | null;
}

const DAY_MS = 86_400_000;

/**
 * The offers side by side: open ones first, the nearest decision first,
 * then the rest; the open offer with the most cash a year marked.
 */
export function compareOffers<T extends ComparableOffer>(offers: readonly T[], today: Date): ComparedOffer<T>[] {
  const rows = offers.map((offer) => ({
    offer,
    cashUsd: cashUsdPerYear(offer),
    bestCash: false,
    daysToDecide: offer.decisionBy ? Math.ceil((offer.decisionBy.getTime() - today.getTime()) / DAY_MS) : null,
  }));
  const open = rows.filter((r) => r.offer.status === 'open' && r.cashUsd !== null);
  const top = Math.max(...open.map((r) => r.cashUsd as number));
  if (open.length > 1) for (const r of open) r.bestCash = r.cashUsd === top;
  const rank = (r: ComparedOffer<T>) => (r.offer.status === 'open' ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.daysToDecide ?? Infinity) - (b.daysToDecide ?? Infinity));
}

/** A yyyy-mm-dd from a form, as a UTC day; anything else is no date. */
export function parseDay(raw: string | null | undefined): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const d = new Date(`${raw.trim()}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw.trim() ? null : d;
}

/** The zone's offset from UTC at `at`, in minutes (Asia/Jerusalem in summer: 180). */
function offsetMinutes(at: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/**
 * A `datetime-local` value ("2026-10-27T14:30") read as wall time in `zone`,
 * as the instant it names. Null for anything that is not one.
 */
export function wallTimeToUtc(raw: string | null | undefined, zone: string): Date | null {
  const m = raw?.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(guess) || new Date(guess).toISOString().slice(0, 16) !== raw!.trim()) return null;
  // Twice: the offset at the guess, then at the instant that gives (a change of clocks between them).
  const first = guess - offsetMinutes(new Date(guess), zone) * 60_000;
  return new Date(guess - offsetMinutes(new Date(first), zone) * 60_000);
}

/** The instant as a `datetime-local` value in `zone`, for a form to show back. */
export function utcToWallTime(at: Date, zone: string): string {
  return new Date(at.getTime() + offsetMinutes(at, zone) * 60_000).toISOString().slice(0, 16);
}

/** The day after an interview, when the thank-you note is due (a task on Today). */
export function thankYouDay(scheduledAt: Date, zone: string): Date {
  const day = utcToWallTime(scheduledAt, zone).slice(0, 10);
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + DAY_MS);
}
