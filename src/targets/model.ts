import { z } from 'zod';
import { employerKey } from '../employer';
import { PRIORITIES, type Priority } from '../followups/model';

/*
 * Target companies (ADR 1037), pure: the companies the person is aiming at,
 * what they hold about each one on this machine, and what is missing.
 *
 * The rules that matter:
 * - A company is who hires, keyed by `employer.ts:employerKey` (ADR 0056), the
 *   key research (ADR 1014) and contacts (ADR 1015) are filed under, so one
 *   row finds them all and two spellings of a name are one target.
 * - A gap is read off what is stored here and nothing else: no source is read
 *   and no company is watched to fill one. A step outside this machine (look
 *   at their careers page, write to someone) is shown as a plan the person
 *   carries out, never taken.
 * - The notes are the person's own: the store keeps them off the activity log.
 */

export const INTEREST_LEVELS = ['very_interested', 'interested', 'exploring', 'paused', 'not_interested'] as const;
export type InterestLevel = (typeof INTEREST_LEVELS)[number];

/** How many targets one install keeps. */
export const MAX_TARGETS = 200;
const MAX_NAME = 200;
const MAX_SECTOR = 80;
const MAX_NOTES = 4_000;

const TargetFieldsSchema = z.object({
  name: z.string().trim().min(1).max(MAX_NAME),
  interest: z.enum(INTEREST_LEVELS),
  sector: z
    .string()
    .trim()
    .max(MAX_SECTOR)
    .nullish()
    .transform((v) => (v ? v.replace(/\s+/g, ' ') : null)),
  priority: z.enum(PRIORITIES),
  notes: z
    .string()
    .trim()
    .max(MAX_NOTES)
    .nullish()
    .transform((v) => (v ? v : null)),
});
export type TargetFields = z.infer<typeof TargetFieldsSchema>;

export type TargetField = 'name' | 'interest' | 'sector' | 'priority' | 'notes';
export type TargetFormResult = { ok: true; fields: TargetFields; key: string } | { ok: false; field: TargetField };

const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The form, read whole; the first field it cannot read is named, and a name with no letters or digits is no company. */
export function targetFromForm(form: Record<string, unknown>): TargetFormResult {
  const parsed = TargetFieldsSchema.safeParse({
    name: text(form.name) ?? '',
    interest: text(form.interest) || 'interested',
    sector: text(form.sector),
    priority: text(form.priority) || 'normal',
    notes: text(form.notes),
  });
  if (!parsed.success) return { ok: false, field: (parsed.error.issues[0]?.path[0] as TargetField | undefined) ?? 'name' };
  const key = employerKey(parsed.data.name);
  if (!key) return { ok: false, field: 'name' };
  return { ok: true, fields: parsed.data, key };
}

/** The form as typed, for drawing it again after a refusal. */
export function targetDraft(form: Record<string, unknown>): TargetFields {
  const interest = text(form.interest);
  const priority = text(form.priority);
  return {
    name: (text(form.name) ?? '').trim().slice(0, MAX_NAME),
    interest: (INTEREST_LEVELS as readonly string[]).includes(interest ?? '') ? (interest as InterestLevel) : 'interested',
    sector: (text(form.sector) ?? '').trim().slice(0, MAX_SECTOR) || null,
    priority: (PRIORITIES as readonly string[]).includes(priority ?? '') ? (priority as Priority) : 'normal',
    notes: (text(form.notes) ?? '').slice(0, MAX_NOTES) || null,
  };
}

/** A new target's form; `name` prefilled from a link ("Track this company"). */
export function blankTarget(name = ''): TargetFields {
  return { name: name.trim().slice(0, MAX_NAME), interest: 'interested', sector: null, priority: 'normal', notes: null };
}

/** The interest on a stored row, read back; a value no longer offered is "interested". */
export function interestOf(raw: string): InterestLevel {
  return (INTEREST_LEVELS as readonly string[]).includes(raw) ? (raw as InterestLevel) : 'interested';
}

/** Still being pursued: paused and not-interested companies are listed, but nothing is owed on them. */
export function isPursued(interest: InterestLevel): boolean {
  return interest !== 'paused' && interest !== 'not_interested';
}

/** What this machine holds about one company. */
export interface CompanyHoldings {
  /** Stored postings still in play: not dismissed, not found closed. */
  openJobs: number;
  /** Research findings not retired and not expired. */
  currentResearch: number;
  /** Research findings not retired, expired. */
  expiredResearch: number;
  contacts: number;
  /** Follow-ups not done, about one of its jobs or one of its people. */
  openTasks: number;
}

export const EMPTY_HOLDINGS: CompanyHoldings = { openJobs: 0, currentResearch: 0, expiredResearch: 0, contacts: 0, openTasks: 0 };

const GAP_CODES = ['no_open_jobs', 'no_research', 'research_expired', 'jobs_without_follow_up'] as const;
export type GapCode = (typeof GAP_CODES)[number];

/**
 * What is missing for a company still pursued, in the order worth fixing:
 * no research at all (or only expired findings), no posting in play here, and
 * postings in play with nothing planned about them. A paused or
 * not-interested company owes nothing.
 */
export function gapsOf(interest: InterestLevel, h: CompanyHoldings): GapCode[] {
  if (!isPursued(interest)) return [];
  const gaps: GapCode[] = [];
  if (h.currentResearch === 0) gaps.push(h.expiredResearch > 0 ? 'research_expired' : 'no_research');
  if (h.openJobs === 0) gaps.push('no_open_jobs');
  else if (h.openTasks === 0) gaps.push('jobs_without_follow_up');
  return gaps;
}

/** The step a gap asks for: a page here, or a plan for the person outside. Nothing is taken on their behalf. */
export type GapStep = { kind: 'page'; href: string } | { kind: 'plan' };

export function stepFor(gap: GapCode, target: { name: string; employerKey: string }): GapStep {
  switch (gap) {
    case 'no_research':
    case 'research_expired':
      return { kind: 'page', href: `/research/new?company=${encodeURIComponent(target.name)}` };
    case 'jobs_without_follow_up':
      return { kind: 'page', href: '/follow-ups' };
    case 'no_open_jobs':
      // Looking for an opening is the person's own visit: no source is read, no page is watched from here.
      return { kind: 'plan' };
  }
}

const INTEREST_RANK: Record<InterestLevel, number> = { very_interested: 0, interested: 1, exploring: 2, paused: 3, not_interested: 4 };
const PRIORITY_RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

/** The list's order: pursued before paused, then priority, then interest, then name. */
export function compareTargets(a: { interest: InterestLevel; priority: Priority; name: string }, b: { interest: InterestLevel; priority: Priority; name: string }): number {
  const pursued = Number(!isPursued(a.interest)) - Number(!isPursued(b.interest));
  if (pursued !== 0) return pursued;
  return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || INTEREST_RANK[a.interest] - INTEREST_RANK[b.interest] || a.name.localeCompare(b.name);
}

export type TargetFilter = 'all' | 'gaps' | InterestLevel;

export function parseTargetFilter(raw: string | undefined): TargetFilter {
  return raw === 'gaps' || (INTEREST_LEVELS as readonly string[]).includes(raw ?? '') ? (raw as TargetFilter) : 'all';
}

export function passesFilter(filter: TargetFilter, interest: InterestLevel, gaps: readonly GapCode[]): boolean {
  if (filter === 'all') return true;
  if (filter === 'gaps') return gaps.length > 0;
  return interest === filter;
}

/**
 * Postings in play whose company has no current research: the person's own
 * picks (saved, applied) and every open posting at a company they target.
 * A posting that names no company has nobody to research and is left out.
 */
export function jobsLackingResearch<J extends { employerKey: string | null; status: string }>(jobs: readonly J[], researched: ReadonlySet<string>, targeted: ReadonlySet<string>): J[] {
  return jobs.filter((j) => j.employerKey !== null && !researched.has(j.employerKey) && (j.status === 'SAVED' || j.status === 'APPLIED' || targeted.has(j.employerKey)));
}
