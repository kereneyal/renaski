import { z } from 'zod';
import type { VerificationEvidence } from '../verification/prompts';

/*
 * Research facts (ADR 1014, spec §6.7 and §7.6): what is known about a
 * company, each finding with its source, the source's date, when it was
 * collected, what kind of finding it is, how sure it is and when it goes
 * stale. Pure: the shapes, the defaults and the rules a reader asks.
 *
 * The rules that matter:
 * - A finding the AI brought (the "Is it real?" check) lands `unverified`
 *   and unconfirmed. Only the person confirms one or calls it a fact.
 * - A fact needs a source address: "fact" with nothing to check it against
 *   is refused.
 * - Every finding expires. A default per subject (news goes stale in three
 *   months, a product in a year); the person may set another date.
 * - Outreach (spec §7.6: "no finding without a source in an external
 *   message") reads `usableInOutreach` only: confirmed, a fact, a source
 *   address, still fresh, not retired.
 */

export const RESEARCH_SUBJECTS = ['product', 'customers', 'business_model', 'size_stage', 'locations', 'news', 'growth', 'risk', 'team', 'other'] as const;
export type ResearchSubject = (typeof RESEARCH_SUBJECTS)[number];

export const RESEARCH_KINDS = ['fact', 'estimate', 'unverified'] as const;
export type ResearchKind = (typeof RESEARCH_KINDS)[number];

export const RESEARCH_CONFIDENCE = ['high', 'medium', 'low'] as const;
export type ResearchConfidence = (typeof RESEARCH_CONFIDENCE)[number];

const DAY_MS = 86_400_000;

/** How long a finding on each subject stays current when nobody says otherwise, in days. */
export const SHELF_LIFE_DAYS: Record<ResearchSubject, number> = {
  product: 365,
  customers: 180,
  business_model: 365,
  size_stage: 180,
  locations: 365,
  news: 90,
  growth: 120,
  risk: 120,
  team: 180,
  other: 180,
};

const MAX_STATEMENT = 2_000;
const MAX_TITLE = 300;
const MAX_URL = 2_000;

/** http(s) or nothing: a source address a page may link to (same rule as web/format.ts:safeHref). */
export function sourceAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export const ResearchFieldsSchema = z
  .object({
    companyName: z.string().trim().min(1).max(MAX_TITLE),
    subject: z.enum(RESEARCH_SUBJECTS),
    statement: z.string().trim().min(1).max(MAX_STATEMENT),
    sourceUrl: z
      .string()
      .trim()
      .max(MAX_URL)
      .nullish()
      .transform((v) => sourceAddress(v)),
    sourceTitle: z
      .string()
      .trim()
      .max(MAX_TITLE)
      .nullish()
      .transform((v) => (v ? v : null)),
    sourceDate: z.date().nullish().transform((v) => v ?? null),
    kind: z.enum(RESEARCH_KINDS),
    confidence: z.enum(RESEARCH_CONFIDENCE),
    expiresAt: z.date().nullish().transform((v) => v ?? null),
  })
  .refine((f) => f.kind !== 'fact' || f.sourceUrl !== null, { message: 'a fact needs a source address', path: ['sourceUrl'] });
export type ResearchFields = z.infer<typeof ResearchFieldsSchema>;

export interface ResearchRecord extends ResearchFields {
  collectedAt: Date;
  confirmedAt: Date | null;
  retiredAt: Date | null;
}

/** When a finding expires: the date the person set, else the subject's shelf life from the source's date (or, with none, from when it was collected). */
export function expiryOf(f: Pick<ResearchFields, 'subject' | 'sourceDate' | 'expiresAt'>, collectedAt: Date): Date {
  if (f.expiresAt) return f.expiresAt;
  const from = f.sourceDate && f.sourceDate.getTime() < collectedAt.getTime() ? f.sourceDate : collectedAt;
  return new Date(from.getTime() + SHELF_LIFE_DAYS[f.subject] * DAY_MS);
}

export function isExpired(f: Pick<ResearchRecord, 'subject' | 'sourceDate' | 'expiresAt' | 'collectedAt'>, now: Date): boolean {
  return expiryOf(f, f.collectedAt).getTime() <= now.getTime();
}

/** What a message to someone outside may rest on: the person's confirmed fact, with its source, still current. */
export function usableInOutreach(f: ResearchRecord, now: Date): boolean {
  return f.retiredAt === null && f.confirmedAt !== null && f.kind === 'fact' && f.sourceUrl !== null && !isExpired(f, now);
}

export type ResearchState = 'retired' | 'expired' | 'unconfirmed' | 'usable' | 'context';

/** One word for the list: retired, expired, still to confirm, usable in outreach, or confirmed context (an estimate or unverified note). */
export function researchState(f: ResearchRecord, now: Date): ResearchState {
  if (f.retiredAt) return 'retired';
  if (isExpired(f, now)) return 'expired';
  if (!f.confirmedAt) return 'unconfirmed';
  return usableInOutreach(f, now) ? 'usable' : 'context';
}

/** The verifier's checks, read as subjects. A posting-only check (its age, its wording) says nothing about the company and is left out. */
const CHECK_SUBJECT: Partial<Record<VerificationEvidence['check'], ResearchSubject>> = {
  careers_page: 'other',
  linkedin: 'size_stage',
  reputation: 'risk',
  named_humans: 'team',
  salary: 'other',
  other: 'other',
};

export interface DraftFinding {
  subject: ResearchSubject;
  statement: string;
  sourceUrl: string;
}

/**
 * The "Is it real?" check's findings as research drafts: one per finding
 * that names a source address and says something about the company. Every
 * draft is `unverified` with low confidence until the person reads it; the
 * model's own signal is not a confidence.
 */
export function draftsFromVerification(evidence: readonly VerificationEvidence[]): DraftFinding[] {
  const out: DraftFinding[] = [];
  const seen = new Set<string>();
  for (const e of evidence) {
    const subject = CHECK_SUBJECT[e.check];
    const sourceUrl = sourceAddress(e.url);
    const statement = e.finding.trim().slice(0, MAX_STATEMENT);
    if (!subject || !sourceUrl || !statement) continue;
    const key = `${sourceUrl}\n${statement.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ subject, statement, sourceUrl });
  }
  return out;
}

/** A yyyy-mm-dd from a form, as a UTC day; anything else is no date. */
export function parseDay(raw: string | null | undefined): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const d = new Date(`${raw.trim()}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw.trim() ? null : d;
}
