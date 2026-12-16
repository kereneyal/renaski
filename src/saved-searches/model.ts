import type { Prisma } from '../generated/prisma/client';
import { z } from 'zod';
import type { WorkplaceCode } from '../location';
import { parsePlaces, parsePosted, parseWorkplaces, placeWhere, postedWhere } from '../web/job-facets';
import { nextHourStart } from '../notifications/model';
import { zonedParts } from '../user-schedule';

/*
 * Saved searches (ADR 1036), pure: a named set of filters over the jobs this
 * install already stores, what counts as new since the person last looked,
 * and an alert plan. Nothing here reads a source, sends or schedules a
 * message: the plan says when a look is due and drafts the line a future
 * alert would carry, and the list on the page is the only place it shows.
 * The inbox's match notices (ADR 1026) stay the one alert per posting.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many saved searches one install keeps. */
export const MAX_SAVED_SEARCHES = 50;
/** How many of a search's newest matches its page lists. */
export const RESULT_LIMIT = 50;
const MAX_NAME = 80;
const MAX_TERMS = 8;
const MAX_TERM = 60;
const MAX_COMPANY = 80;

export interface SearchCriteria {
  /** Every one must appear in the title, the text or the place (as /jobs reads `q`). */
  keywords: string[];
  /** Country / region codes or "unknown" (ADR 0031), any of them. */
  places: string[];
  workplaces: WorkplaceCode[];
  /** The best search's fit at least this; null = scored or not. */
  minFit: number | null;
  /** Part of who hires, or of the source's name; empty = any company. */
  company: string;
  /** The posted window of /jobs: 24h, 7d, 30d or unknown; empty = any date. */
  posted: string;
}

export const ALERT_MODES = ['off', 'daily', 'weekly'] as const;
export type AlertMode = (typeof ALERT_MODES)[number];

export interface AlertPlan {
  mode: AlertMode;
  /** The hour of the look, in the dashboard's zone. */
  hour: number;
  /** 1 = Monday … 7 = Sunday; read only for `weekly`. */
  weekday: number;
}

const DEFAULT_HOUR = 8;
const DEFAULT_WEEKDAY = 1;

/** "react, node.js ,react" → the terms once each, in the order typed. */
export function keywordTerms(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(',')) {
    const term = part.trim().replace(/\s+/g, ' ').slice(0, MAX_TERM);
    if (term && !out.some((t) => t.toLowerCase() === term.toLowerCase())) out.push(term);
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

const StoredCriteria = z.object({
  keywords: z.array(z.string()).default([]),
  places: z.array(z.string()).default([]),
  workplaces: z.array(z.string()).default([]),
  minFit: z.number().int().min(0).max(100).nullable().default(null),
  company: z.string().default(''),
  posted: z.string().default(''),
});

/** A stored value read back through the same rules a form goes through; one that no longer reads is "everything". */
export function readCriteria(raw: unknown): SearchCriteria {
  const parsed = StoredCriteria.safeParse(raw ?? {});
  const c = parsed.success ? parsed.data : StoredCriteria.parse({});
  return {
    keywords: keywordTerms(c.keywords.join(',')),
    places: parsePlaces(c.places.join(',')),
    workplaces: parseWorkplaces(c.workplaces.join(',')),
    minFit: c.minFit,
    company: c.company.trim().slice(0, MAX_COMPANY),
    posted: parsePosted(c.posted),
  };
}

const StoredPlan = z.object({
  mode: z.enum(ALERT_MODES).default('off'),
  hour: z.number().int().min(0).max(23).default(DEFAULT_HOUR),
  weekday: z.number().int().min(1).max(7).default(DEFAULT_WEEKDAY),
});

export function readPlan(raw: unknown): AlertPlan {
  const parsed = StoredPlan.safeParse(raw ?? {});
  return parsed.success ? parsed.data : StoredPlan.parse({});
}

export interface SearchInput {
  name: string;
  criteria: SearchCriteria;
  plan: AlertPlan;
}

export type FormField = 'name' | 'minFit' | 'hour' | 'weekday' | 'mode';
export type FormResult = { ok: true; input: SearchInput } | { ok: false; field: FormField };

const text = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(',') : '');

/** The whole form, read with `parseBody({ all: true })`; the first field it cannot read is named and nothing is saved. */
export function searchFromForm(form: Record<string, unknown>): FormResult {
  const name = text(form.name).trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > MAX_NAME) return { ok: false, field: 'name' };
  const fitText = text(form.minFit).trim();
  const minFit = fitText === '' ? null : /^\d{1,3}$/.test(fitText) && Number(fitText) <= 100 ? Number(fitText) : NaN;
  if (Number.isNaN(minFit)) return { ok: false, field: 'minFit' };
  const mode = text(form.mode) || 'off';
  if (!(ALERT_MODES as readonly string[]).includes(mode)) return { ok: false, field: 'mode' };
  const hour = whole(text(form.hour), 0, 23, DEFAULT_HOUR);
  if (hour === null) return { ok: false, field: 'hour' };
  const weekday = whole(text(form.weekday), 1, 7, DEFAULT_WEEKDAY);
  if (weekday === null) return { ok: false, field: 'weekday' };
  return {
    ok: true,
    input: {
      name,
      criteria: {
        keywords: keywordTerms(text(form.keywords)),
        places: parsePlaces(text(form.country)),
        workplaces: parseWorkplaces(text(form.workplace)),
        minFit,
        company: text(form.company).trim().replace(/\s+/g, ' ').slice(0, MAX_COMPANY),
        posted: parsePosted(text(form.posted)),
      },
      plan: { mode: mode as AlertMode, hour, weekday },
    },
  };
}

/** The form as typed, for drawing it again after a refusal: what cannot be read takes its default. */
export function draftFromForm(form: Record<string, unknown>): SearchInput {
  const mode = text(form.mode);
  const fit = text(form.minFit).trim();
  return {
    name: text(form.name).trim().slice(0, MAX_NAME),
    criteria: {
      keywords: keywordTerms(text(form.keywords)),
      places: parsePlaces(text(form.country)),
      workplaces: parseWorkplaces(text(form.workplace)),
      minFit: /^\d{1,3}$/.test(fit) && Number(fit) <= 100 ? Number(fit) : null,
      company: text(form.company).trim().slice(0, MAX_COMPANY),
      posted: parsePosted(text(form.posted)),
    },
    plan: {
      mode: (ALERT_MODES as readonly string[]).includes(mode) ? (mode as AlertMode) : 'off',
      hour: whole(text(form.hour), 0, 23, DEFAULT_HOUR) ?? DEFAULT_HOUR,
      weekday: whole(text(form.weekday), 1, 7, DEFAULT_WEEKDAY) ?? DEFAULT_WEEKDAY,
    },
  };
}

/** A new search's form before anything is typed. */
export function blankSearch(criteria: SearchCriteria): SearchInput {
  return { name: '', criteria, plan: { mode: 'off', hour: DEFAULT_HOUR, weekday: DEFAULT_WEEKDAY } };
}

function whole(raw: string, min: number, max: number, fallback: number): number | null {
  if (raw.trim() === '') return fallback;
  if (!/^\d{1,2}$/.test(raw.trim())) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

/** What /jobs holds in its address, as a new search's starting point ("Save this search"). */
export function criteriaFromJobsQuery(q: Readonly<Record<string, string | undefined>>): SearchCriteria {
  const fit = q.minFit && /^\d{1,3}$/.test(q.minFit) && Number(q.minFit) <= 100 ? Number(q.minFit) : null;
  return {
    keywords: keywordTerms(q.q ?? ''),
    places: parsePlaces(q.country),
    workplaces: parseWorkplaces(q.workplace),
    minFit: fit,
    company: '',
    posted: parsePosted(q.posted),
  };
}

/** "Save this search" on /jobs: the parts of its filters a saved search holds, as the new-search form's query. */
export function newSearchHref(f: { q: string; country: string[]; workplace: string[]; minFit: string; posted: string }): string {
  const usp = new URLSearchParams();
  if (f.q.trim()) usp.set('q', f.q.trim());
  if (f.country.length > 0) usp.set('country', f.country.join(','));
  if (f.workplace.length > 0) usp.set('workplace', f.workplace.join(','));
  if (f.minFit) usp.set('minFit', f.minFit);
  if (f.posted) usp.set('posted', f.posted);
  const qs = usp.toString();
  return qs ? `/saved-searches/new?${qs}` : '/saved-searches/new';
}

/**
 * The jobs a search matches, as a where-clause: never a dismissed one, and
 * each criterion narrows. The route adds the muted companies' rule (ADR 0056),
 * as /jobs does.
 */
export function criteriaWhere(c: SearchCriteria, now: Date): Prisma.JobWhereInput {
  const and: Prisma.JobWhereInput[] = [];
  for (const term of c.keywords) {
    and.push({
      OR: [
        { title: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        { location: { contains: term, mode: 'insensitive' } },
      ],
    });
  }
  if (c.company) {
    and.push({ OR: [{ employer: { contains: c.company, mode: 'insensitive' } }, { company: { name: { contains: c.company, mode: 'insensitive' } } }] });
  }
  const place = placeWhere(c.places);
  if (place) and.push(place);
  if (c.workplaces.length > 0) and.push({ workplace: { in: c.workplaces } });
  const posted = postedWhere(c.posted, now);
  if (posted) and.push(posted);
  return {
    status: { not: 'DISMISSED' },
    ...(c.minFit === null ? {} : { fitScore: { gte: c.minFit } }),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

/** How many filters a search holds; zero = every job still in play. */
export function criteriaCount(c: SearchCriteria): number {
  return c.keywords.length + c.places.length + c.workplaces.length + (c.minFit === null ? 0 : 1) + (c.company ? 1 : 0) + (c.posted ? 1 : 0);
}

/** New = found after the person last marked the search seen; before the first look, after it was saved. */
export function seenSince(search: { lastViewedAt: Date | null; createdAt: Date }): Date {
  return search.lastViewedAt ?? search.createdAt;
}

export function isNew(fetchedAt: Date, since: Date): boolean {
  return fetchedAt.getTime() > since.getTime();
}

/** The first planned look after `now`, in `zone`; null when the plan is off. */
export function nextPlannedAt(plan: AlertPlan, now: Date, zone: string): Date | null {
  if (plan.mode === 'off') return null;
  let at = nextHourStart(now, zone, plan.hour);
  if (plan.mode === 'weekly') {
    for (let i = 0; i < 8 && zonedParts(at, zone).weekday !== plan.weekday; i++) at = nextHourStart(at, zone, plan.hour);
  }
  return at;
}

/** The last planned look at or before `now`; null when the plan is off or none has come round yet. */
export function lastPlannedAt(plan: AlertPlan, now: Date, zone: string): Date | null {
  if (plan.mode === 'off') return null;
  const back = plan.mode === 'weekly' ? 7 : 1;
  const at = nextPlannedAt(plan, new Date(now.getTime() - back * DAY_MS), zone);
  return at !== null && at.getTime() <= now.getTime() ? at : null;
}

/**
 * A look is due when a planned time has passed since the person last looked
 * and something new is waiting. That is all the plan does: the list marks the
 * search, and nothing is stored or sent.
 */
export function lookDue(plan: AlertPlan, since: Date, newCount: number, now: Date, zone: string): boolean {
  const last = lastPlannedAt(plan, now, zone);
  return last !== null && last.getTime() > since.getTime() && newCount > 0;
}

/** The weekdays in the form's order. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
