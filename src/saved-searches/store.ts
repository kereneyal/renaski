import type { JobStatus, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { withoutMuted } from '../employer';
import { mutedKeys } from '../jobs/employer-store';
import { criteriaWhere, MAX_SAVED_SEARCHES, readCriteria, readPlan, RESULT_LIMIT, seenSince, type AlertPlan, type SearchCriteria, type SearchInput } from './model';

/*
 * ADR 1036: the only file that touches `saved_search`. Its job reads are the
 * rows /jobs would show (muted companies hidden, ADR 0056); every write is the
 * person's and goes on the activity log by reference, never by its words.
 */

export interface SavedSearchRow {
  id: number;
  name: string;
  criteria: SearchCriteria;
  plan: AlertPlan;
  lastViewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function rowOf(r: { id: number; name: string; criteria: unknown; alertPlan: unknown; lastViewedAt: Date | null; createdAt: Date; updatedAt: Date }): SavedSearchRow {
  return { id: r.id, name: r.name, criteria: readCriteria(r.criteria), plan: readPlan(r.alertPlan), lastViewedAt: r.lastViewedAt, createdAt: r.createdAt, updatedAt: r.updatedAt };
}

export async function listSavedSearches(): Promise<SavedSearchRow[]> {
  const rows = await prisma.savedSearch.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return rows.map(rowOf);
}

export async function getSavedSearch(id: number): Promise<SavedSearchRow | null> {
  const row = await prisma.savedSearch.findUnique({ where: { id } });
  return row ? rowOf(row) : null;
}

/** The where-clause of a search as /jobs would read it: the muted companies stay out of sight. */
async function matchWhere(criteria: SearchCriteria, now: Date): Promise<Prisma.JobWhereInput> {
  const unmuted = withoutMuted(await mutedKeys());
  const where = criteriaWhere(criteria, now);
  return unmuted ? { AND: [where, unmuted] } : where;
}

export interface SearchCounts {
  total: number;
  fresh: number;
}

/** Two counts a search: all it matches, and what was found since the person last looked. */
export async function countFor(search: SavedSearchRow, now: Date): Promise<SearchCounts> {
  const where = await matchWhere(search.criteria, now);
  const [total, fresh] = await Promise.all([
    prisma.job.count({ where }),
    prisma.job.count({ where: { AND: [where, { fetchedAt: { gt: seenSince(search) } }] } }),
  ]);
  return { total, fresh };
}

export interface ResultJob {
  id: number;
  title: string;
  employer: string | null;
  company: { name: string; atsType: string };
  location: string;
  fitScore: number | null;
  status: JobStatus;
  fetchedAt: Date;
}

/** The newest RESULT_LIMIT matches, newest first. */
export async function resultsFor(criteria: SearchCriteria, now: Date): Promise<ResultJob[]> {
  return prisma.job.findMany({
    where: await matchWhere(criteria, now),
    select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } }, location: true, fitScore: true, status: true, fetchedAt: true },
    orderBy: [{ fetchedAt: 'desc' }, { id: 'desc' }],
    take: RESULT_LIMIT,
  });
}

const json = (v: SearchCriteria | AlertPlan): Prisma.InputJsonValue => v as unknown as Prisma.InputJsonValue;

export type CreateOutcome = { ok: true; id: number } | { ok: false; reason: 'full' };

export async function createSavedSearch(input: SearchInput): Promise<CreateOutcome> {
  if ((await prisma.savedSearch.count()) >= MAX_SAVED_SEARCHES) return { ok: false, reason: 'full' };
  const row = await prisma.savedSearch.create({ data: { name: input.name, criteria: json(input.criteria), alertPlan: json(input.plan) } });
  await recordEvent({ actor: 'user', action: 'saved-search.created', entityType: 'saved_search', entityId: row.id, details: { alert: input.plan.mode } });
  return { ok: true, id: row.id };
}

/** False when the search is gone. */
export async function updateSavedSearch(id: number, input: SearchInput): Promise<boolean> {
  const done = await prisma.savedSearch.updateMany({ where: { id }, data: { name: input.name, criteria: json(input.criteria), alertPlan: json(input.plan) } });
  if (done.count === 0) return false;
  await recordEvent({ actor: 'user', action: 'saved-search.edited', entityType: 'saved_search', entityId: id, details: { alert: input.plan.mode } });
  return true;
}

/** Everything found up to `at` stops being new. False when the search is gone. */
export async function markSeen(id: number, at: Date): Promise<boolean> {
  const done = await prisma.savedSearch.updateMany({ where: { id }, data: { lastViewedAt: at } });
  return done.count > 0;
}

/** The search only: no job is touched. False when it was already gone. */
export async function deleteSavedSearch(id: number): Promise<boolean> {
  const done = await prisma.savedSearch.deleteMany({ where: { id } });
  if (done.count === 0) return false;
  await recordEvent({ actor: 'user', action: 'saved-search.deleted', entityType: 'saved_search', entityId: id });
  return true;
}
