/*
 * What Today puts first (ADR 1054): out of everything already stored, the one
 * step that matters most, and what is waiting behind it. Pure, so the order is
 * a tested rule rather than a page's layout. Every answer is a link to a page
 * on this machine: the ladder recommends, the person acts, and nothing here
 * applies, sends, reads a transcript or asks a model. Tested in
 * today-plan.test.ts.
 */

import type { ReadyPack } from '../pack/store';
import type { ShortlistEntry } from './jobs-shortlist';
import { jobHref } from './job-tabs';
import type { NextThing } from './next-things';
import type { Attention, CardItem, TaskItem } from './today';

/** An interview this close outranks every other step. */
const INTERVIEW_SOON_MS = 2 * 24 * 60 * 60 * 1000;
/** How many matches the waiting list names; the rest are one link away on Opportunities. */
const WAITING_MATCHES = 3;

/** A round on the calendar, in the shape the page draws it. */
export interface UpcomingRound {
  id: number;
  name: string;
  jobTitle: string;
  company: string | null;
  scheduledAt: Date;
  /** A preparation pack exists for it (ADR 1048). */
  prepared: boolean;
}

export type RecommendationKind = 'interview' | 'overdue' | 'approval' | 'dueToday' | 'speakapp' | 'ready' | 'pack' | 'match' | 'review' | 'stalled' | 'start' | 'clear';

export interface Recommendation {
  kind: RecommendationKind;
  /** A local page. Always a link: taking the step is the person's press there. */
  href: string;
  /** What it is about: a stored name, data, never worded by us. */
  subject: string | null;
  /** Worded elsewhere and handed through: the first-run step's own sentence. */
  detail: string | null;
  /** How many of this kind wait. */
  count: number;
}

export interface TodayFacts {
  attention: Attention;
  rounds: readonly UpcomingRound[];
  approvals: number;
  /** Recordings waiting, by the stored count; 0 while disconnected. */
  recordings: number;
  packs: readonly ReadyPack[];
  matches: readonly ShortlistEntry[];
  firstSteps: readonly NextThing[] | null;
  /** New jobs no AI has scored and the person has not looked at yet (Windows acceptance: Today said nothing waited). */
  unreviewed?: number;
  now: Date;
}

const taskHref = (task: TaskItem): string => (task.jobId === null ? '/follow-ups' : `/jobs/${task.jobId}`);

/**
 * The ladder, first true rung wins: what has a clock on it, then what someone
 * is waiting on the person for, then what moves an application forward.
 */
export function recommend(f: TodayFacts): Recommendation {
  const step = (kind: RecommendationKind, href: string, subject: string | null, count = 1, detail: string | null = null): Recommendation => ({ kind, href, subject, detail, count });
  const { overdue, dueToday, ready, stalled } = f.attention;

  const soon = f.rounds.find((r) => r.scheduledAt.getTime() - f.now.getTime() <= INTERVIEW_SOON_MS);
  if (soon) return step('interview', `/interviews/${soon.id}`, `${soon.name} · ${soon.jobTitle}`);
  if (overdue[0]) return step('overdue', taskHref(overdue[0]), overdue[0].title, overdue.length);
  if (f.approvals > 0) return step('approval', '/approvals', null, f.approvals);
  if (dueToday[0]) return step('dueToday', taskHref(dueToday[0]), dueToday[0].title, dueToday.length);
  if (f.recordings > 0) return step('speakapp', '/interviews/speakapp', null, f.recordings);
  if (ready[0]) return step('ready', `/jobs/${ready[0].id}`, ready[0].title, ready.length);
  if (f.packs[0]) return step('pack', jobHref(f.packs[0].jobId, 'pack'), `${f.packs[0].title} · ${f.packs[0].company}`, f.packs.length);
  if (f.matches[0]) return step('match', f.matches[0].action.href, f.matches[0].title, f.matches.length);
  if ((f.unreviewed ?? 0) > 0) return step('review', '/jobs?view=unreviewed', null, f.unreviewed);
  if (stalled[0]) return step('stalled', `/jobs/${stalled[0].id}`, stalled[0].title, stalled.length);
  const first = f.firstSteps?.[0];
  if (first?.href) return step('start', first.href, first.title, 1, first.body);
  return step('clear', '/jobs', null, 0);
}

export interface Waiting {
  packs: ReadyPack[];
  ready: CardItem[];
  matches: ShortlistEntry[];
}

/** Opportunities waiting on the person, each listed once, furthest along first. */
export function waiting(packs: readonly ReadyPack[], ready: readonly CardItem[], matches: readonly ShortlistEntry[]): Waiting {
  const packIds = new Set(packs.map((p) => p.jobId));
  const readyNotPacked = ready.filter((c) => !packIds.has(c.id));
  const listed = new Set([...packIds, ...readyNotPacked.map((c) => c.id)]);
  return {
    packs: [...packs],
    ready: readyNotPacked,
    matches: matches.filter((m) => !listed.has(m.id)).slice(0, WAITING_MATCHES),
  };
}
