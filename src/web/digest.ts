// ADR 1023: the local daily digest (backlog 29), as pure functions over rows
// the route reads. It is drawn on the dashboard and sent nowhere: no chat, no
// mail, no calendar. Every count is read off a row, never asked of a model, so
// building it costs no AI call.

import { attention, type TaskItem } from './today';

/** The windows the page offers, in days. */
export const DIGEST_WINDOWS = [1, 7] as const;
export type DigestWindow = (typeof DIGEST_WINDOWS)[number];

/** The matches the page lists in full; the rest are only counted. */
export const DIGEST_MATCH_LIMIT = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The window a request names; anything but a week is a day. */
export function readWindow(value: string | undefined): DigestWindow {
  return value === '7' ? 7 : 1;
}

/** Where a window begins, measured back from now. */
export function windowStart(now: Date, days: DigestWindow): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

export interface DigestPosting {
  id: number;
  title: string;
  /** The company as the page names it; "not named" when the posting does not say. */
  company: string;
  companyId: number;
  location: string | null;
  /** Null for a row stored while fetching was paused: news, not yet a match. */
  fitScore: number | null;
  fetchedAt: Date;
}

export interface DigestWatched {
  id: number;
  name: string;
}

export interface DigestInput {
  /** YYYY-MM-DD in the dashboard's zone. */
  today: string;
  /** New and matching postings found in the window, from sources that alert. */
  postings: readonly DigestPosting[];
  /** Open follow-ups. */
  tasks: readonly TaskItem[];
  /** Companies the person watches (★). */
  watched: readonly DigestWatched[];
}

export interface DigestMatch {
  id: number;
  title: string;
  company: string;
  location: string | null;
  fitScore: number;
}

export interface DigestCompany {
  id: number;
  name: string;
  newCount: number;
}

export interface Digest {
  /** Scored postings, best fit first, at most DIGEST_MATCH_LIMIT. */
  matches: DigestMatch[];
  /** Every scored posting in the window, listed or not. */
  matchCount: number;
  /** Postings stored while scoring was paused: news, not yet scored. */
  unscored: number;
  overdue: TaskItem[];
  dueToday: TaskItem[];
  upcoming: TaskItem[];
  /** Watched companies with at least one new posting in the window, most first. */
  companies: DigestCompany[];
  isEmpty: boolean;
}

export function buildDigest(input: DigestInput): Digest {
  const scored = input.postings
    .filter((p): p is DigestPosting & { fitScore: number } => p.fitScore !== null)
    .sort((a, b) => b.fitScore - a.fitScore || b.fetchedAt.getTime() - a.fetchedAt.getTime() || a.id - b.id);
  const unscored = input.postings.length - scored.length;

  const counts = new Map<number, number>();
  for (const p of input.postings) counts.set(p.companyId, (counts.get(p.companyId) ?? 0) + 1);
  const companies = input.watched
    .filter((w) => counts.has(w.id))
    .map((w) => ({ id: w.id, name: w.name, newCount: counts.get(w.id) ?? 0 }))
    .sort((a, b) => b.newCount - a.newCount || a.name.localeCompare(b.name));

  const due = attention(input.tasks, [], input.today);
  const matches = scored.slice(0, DIGEST_MATCH_LIMIT).map((p) => ({
    id: p.id,
    title: p.title,
    company: p.company,
    location: p.location,
    fitScore: p.fitScore,
  }));
  const isEmpty =
    scored.length === 0 && unscored === 0 && companies.length === 0 && due.overdue.length + due.dueToday.length + due.upcoming.length === 0;

  return {
    matches,
    matchCount: scored.length,
    unscored,
    overdue: due.overdue,
    dueToday: due.dueToday,
    upcoming: due.upcoming,
    companies,
    isEmpty,
  };
}
