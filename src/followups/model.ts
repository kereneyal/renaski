import { addDays } from '../web/today';

/*
 * The follow-up planner (ADR 1033). Pure. A follow-up is a `task` row (ADR
 * 1010) with a priority and, beside the job it may name, the contact it is
 * about. This module filters and groups them, lays them out by week, and
 * suggests the follow-ups nobody wrote yet: an application gone quiet, a
 * message the person sent that nobody answered. A suggestion is an offer on
 * the page; nothing becomes a task until the person presses Add, and
 * nothing here sends, books or schedules anything outside this machine.
 */

export const PRIORITIES = ['high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
const PRIORITY_ORDER: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

/** Days of quiet after which an application or an unanswered message is worth a nudge. */
export const QUIET_DAYS = 7;
const WEEK_DAYS = 7;
const MAX_SUGGESTIONS = 10;
const MAX_QUERY = 100;
const MAX_WEEK_OFFSET = 52;

export interface FollowUp {
  id: number;
  title: string;
  /** YYYY-MM-DD. */
  dueOn: string;
  priority: Priority;
  done: boolean;
  job: { id: number; title: string } | null;
  contact: { id: number; name: string; doNotContact: boolean } | null;
}

export function priorityOf(raw: string): Priority {
  return (PRIORITIES as readonly string[]).includes(raw) ? (raw as Priority) : 'normal';
}

export interface FollowUpFilters {
  status: 'open' | 'done' | 'all';
  priority: Priority | 'all';
  link: 'all' | 'job' | 'contact' | 'none';
  q: string;
  view: 'list' | 'week';
  /** Weeks from this one: 0 is the current week. */
  week: number;
}

const DEFAULTS: FollowUpFilters = { status: 'open', priority: 'all', link: 'all', q: '', view: 'list', week: 0 };

function oneOf<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T): T {
  return raw !== undefined && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** The query string read back; anything unknown falls to its default. */
export function parseFollowUpFilters(q: Readonly<Record<string, string | undefined>>): FollowUpFilters {
  const week = Number(q.week);
  return {
    status: oneOf(q.status, ['open', 'done', 'all'] as const, DEFAULTS.status),
    priority: oneOf(q.priority, [...PRIORITIES, 'all'] as const, DEFAULTS.priority),
    link: oneOf(q.link, ['all', 'job', 'contact', 'none'] as const, DEFAULTS.link),
    q: (q.q ?? '').trim().slice(0, MAX_QUERY),
    view: oneOf(q.view, ['list', 'week'] as const, DEFAULTS.view),
    week: Number.isInteger(week) && Math.abs(week) <= MAX_WEEK_OFFSET ? week : 0,
  };
}

/** The page's address for a set of filters; the defaults stay out of it. */
export function followUpsHref(filters: FollowUpFilters, patch: Partial<FollowUpFilters> = {}): string {
  const f = { ...filters, ...patch };
  const usp = new URLSearchParams();
  for (const key of ['status', 'priority', 'link', 'q', 'view', 'week'] as const) {
    if (f[key] !== DEFAULTS[key]) usp.set(key, String(f[key]));
  }
  const s = usp.toString();
  return s ? `/follow-ups?${s}` : '/follow-ups';
}

/** The return address a form may carry: the planner, as it was filtered, and nothing else. */
export function plannerBack(raw: unknown): string | null {
  return typeof raw === 'string' && /^\/follow-ups(\?[\w%=&.+-]*)?$/.test(raw) ? raw : null;
}

export function filterFollowUps(items: readonly FollowUp[], f: FollowUpFilters): FollowUp[] {
  const q = f.q.toLowerCase();
  return items.filter(
    (i) =>
      (f.status === 'all' || (f.status === 'done') === i.done) &&
      (f.priority === 'all' || i.priority === f.priority) &&
      (f.link === 'all' ||
        (f.link === 'job' && i.job !== null) ||
        (f.link === 'contact' && i.contact !== null) ||
        (f.link === 'none' && i.job === null && i.contact === null)) &&
      (q === '' || [i.title, i.job?.title ?? '', i.contact?.name ?? ''].some((s) => s.toLowerCase().includes(q))),
  );
}

/** Soonest first, and on one day the highest priority first. */
function byDueThenPriority(a: FollowUp, b: FollowUp): number {
  return a.dueOn.localeCompare(b.dueOn) || PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.id - b.id;
}

export interface FollowUpGroups {
  overdue: FollowUp[];
  today: FollowUp[];
  thisWeek: FollowUp[];
  later: FollowUp[];
  done: FollowUp[];
}

/** The list view: open ones by when they fall due, the done ones apart. */
export function groupFollowUps(items: readonly FollowUp[], today: string): FollowUpGroups {
  const sorted = [...items].sort(byDueThenPriority);
  const open = sorted.filter((i) => !i.done);
  const horizon = addDays(today, WEEK_DAYS);
  return {
    overdue: open.filter((i) => i.dueOn < today),
    today: open.filter((i) => i.dueOn === today),
    thisWeek: open.filter((i) => i.dueOn > today && i.dueOn <= horizon),
    later: open.filter((i) => i.dueOn > horizon),
    done: sorted.filter((i) => i.done).reverse(),
  };
}

/** The Monday of the week a day falls in, as YYYY-MM-DD. */
export function weekStartOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

export interface WeekDay {
  day: string;
  items: FollowUp[];
}

/** The week view: seven days from Monday, `offset` weeks from the one `today` is in; an open one overdue sits on today. */
export function weekView(items: readonly FollowUp[], today: string, offset: number): WeekDay[] {
  const start = addDays(weekStartOf(today), offset * WEEK_DAYS);
  const days = Array.from({ length: WEEK_DAYS }, (_, i) => addDays(start, i));
  const placed = (i: FollowUp) => (!i.done && i.dueOn < today ? today : i.dueOn);
  return days.map((day) => ({ day, items: items.filter((i) => placed(i) === day).sort(byDueThenPriority) }));
}

export interface QuietJob {
  id: number;
  title: string;
  company: string;
  /** The last day anything happened on it: applied, moved, talked about. */
  lastActivity: string;
}

export interface ContactThread {
  id: number;
  name: string;
  doNotContact: boolean;
  /** The newest interaction: its day and which way it went. */
  last: { at: string; direction: string; jobId: number | null } | null;
}

export type Suggestion =
  | { kind: 'job'; jobId: number; title: string; company: string; quietSince: string }
  | { kind: 'contact'; contactId: number; name: string; sentOn: string; jobId: number | null };

/**
 * What may be worth a follow-up and has none: an application quiet for
 * `QUIET_DAYS`, a message the person sent that nobody answered for as long.
 * A contact marked do-not-contact is never suggested, nor anything an open
 * follow-up already covers.
 */
export function suggestFollowUps(input: { jobs: readonly QuietJob[]; contacts: readonly ContactThread[]; open: readonly FollowUp[] }, today: string): Suggestion[] {
  const cutoff = addDays(today, -QUIET_DAYS);
  const coveredJobs = new Set(input.open.flatMap((f) => (f.job ? [f.job.id] : [])));
  const coveredContacts = new Set(input.open.flatMap((f) => (f.contact ? [f.contact.id] : [])));
  const jobs: Suggestion[] = input.jobs
    .filter((j) => j.lastActivity <= cutoff && !coveredJobs.has(j.id))
    .sort((a, b) => a.lastActivity.localeCompare(b.lastActivity) || a.id - b.id)
    .map((j) => ({ kind: 'job', jobId: j.id, title: j.title, company: j.company, quietSince: j.lastActivity }));
  const contacts: Suggestion[] = input.contacts
    .filter((c) => !c.doNotContact && c.last !== null && c.last.direction === 'outbound' && c.last.at <= cutoff && !coveredContacts.has(c.id))
    .sort((a, b) => a.last!.at.localeCompare(b.last!.at) || a.id - b.id)
    .map((c) => ({ kind: 'contact', contactId: c.id, name: c.name, sentOn: c.last!.at, jobId: c.last!.jobId }));
  return [...contacts, ...jobs].slice(0, MAX_SUGGESTIONS);
}
