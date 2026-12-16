import type { JobStatus, Prisma, TargetCompany } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { withoutMuted } from '../employer';
import { mutedKeys } from '../jobs/employer-store';
import { contactCounts } from '../contacts/store';
import { researchCounts } from '../research/store';
import { priorityOf } from '../followups/model';
import { EMPTY_HOLDINGS, MAX_TARGETS, interestOf, jobsLackingResearch, type CompanyHoldings, type InterestLevel, type TargetFields } from './model';
import type { Priority } from '../followups/model';

/*
 * ADR 1037: the only file that touches `target_company`. Its other reads are
 * what this machine already holds — stored jobs (muted companies hidden, as on
 * /jobs), research through research/store.ts, contacts through
 * contacts/store.ts, open follow-ups. Every write is the person's and goes on
 * the activity log by reference: the notes never do.
 */

export class TargetError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'stale' | 'taken' | 'full',
    /** For `taken`: the target that already holds the company. */
    readonly existingId: number | null = null,
  ) {
    super(message);
    this.name = 'TargetError';
  }
}

export interface TargetRow {
  id: number;
  employerKey: string;
  name: string;
  interest: InterestLevel;
  sector: string | null;
  priority: Priority;
  notes: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const rowOf = (r: TargetCompany): TargetRow => ({ ...r, interest: interestOf(r.interest), priority: priorityOf(r.priority) });

/** A posting still in play: not dismissed, not found closed (ADR 0016). */
const OPEN_JOB: Prisma.JobWhereInput = { status: { not: 'DISMISSED' }, OR: [{ liveness: null }, { liveness: { not: 'expired' } }] };

async function visible(where: Prisma.JobWhereInput): Promise<Prisma.JobWhereInput> {
  const unmuted = withoutMuted(await mutedKeys());
  return unmuted ? { AND: [where, unmuted] } : where;
}

export async function listTargets(): Promise<TargetRow[]> {
  const rows = await prisma.targetCompany.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return rows.map(rowOf);
}

/** Each target's id by its company key — Company monitoring's drawer links to it (ADR 1055). */
export async function targetIdsByKey(): Promise<Map<string, number>> {
  const rows = await prisma.targetCompany.findMany({ select: { id: true, employerKey: true } });
  return new Map(rows.map((r) => [r.employerKey, r.id]));
}

export async function getTarget(id: number): Promise<TargetRow | null> {
  const row = await prisma.targetCompany.findUnique({ where: { id } });
  return row ? rowOf(row) : null;
}

/** Open follow-ups about a company: one of its jobs, or one of its people. */
function openTasksWhere(keys: readonly string[]): Prisma.TaskWhereInput {
  return { doneAt: null, OR: [{ job: { employerKey: { in: [...keys] } } }, { contact: { employerKey: { in: [...keys] } } }] };
}

/** What this machine holds about each company, by key. */
export async function holdingsFor(keys: readonly string[], now: Date): Promise<Map<string, CompanyHoldings>> {
  const out = new Map<string, CompanyHoldings>(keys.map((k) => [k, { ...EMPTY_HOLDINGS }]));
  if (keys.length === 0) return out;
  const [jobs, research, contacts, tasks] = await Promise.all([
    prisma.job.groupBy({ by: ['employerKey'], where: await visible({ AND: [OPEN_JOB, { employerKey: { in: [...keys] } }] }), _count: true }),
    researchCounts(keys, now),
    contactCounts(keys),
    prisma.task.findMany({ where: openTasksWhere(keys), select: { job: { select: { employerKey: true } }, contact: { select: { employerKey: true } } } }),
  ]);
  for (const j of jobs) if (j.employerKey) out.get(j.employerKey)!.openJobs = j._count;
  for (const [key, r] of research) Object.assign(out.get(key)!, { currentResearch: r.current, expiredResearch: r.expired });
  for (const [key, n] of contacts) out.get(key)!.contacts = n;
  for (const task of tasks) {
    // A task about a job at one company and a person at another counts for both, once each.
    const own = new Set([task.job?.employerKey, task.contact?.employerKey].filter((k): k is string => typeof k === 'string' && out.has(k)));
    for (const key of own) out.get(key)!.openTasks++;
  }
  return out;
}

export interface TargetJob {
  id: number;
  title: string;
  employerKey: string | null;
  employer: string | null;
  company: { name: string; atsType: string };
  location: string;
  fitScore: number | null;
  status: JobStatus;
  fetchedAt: Date;
}

const JOB_SELECT = { id: true, title: true, employerKey: true, employer: true, company: { select: { name: true, atsType: true } }, location: true, fitScore: true, status: true, fetchedAt: true } as const;

/** A company's postings in play, newest first. */
export async function openJobsAt(key: string, limit: number): Promise<TargetJob[]> {
  return prisma.job.findMany({ where: await visible({ AND: [OPEN_JOB, { employerKey: key }] }), select: JOB_SELECT, orderBy: [{ fetchedAt: 'desc' }, { id: 'desc' }], take: limit });
}

/** A company's open follow-ups, soonest first. */
export function openTasksAt(key: string, limit: number) {
  return prisma.task.findMany({
    where: openTasksWhere([key]),
    orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, title: true, dueOn: true, priority: true, job: { select: { id: true, title: true } }, contact: { select: { id: true, name: true } } },
  });
}

/** How many postings the gap list reads before it filters: the newest are what the person is weighing. */
const LACKING_SCAN = 400;

/** Postings in play with no current research on their company: the person's own picks and every one at a target. */
export async function jobsWithoutResearch(targetKeys: readonly string[], now: Date, limit: number): Promise<TargetJob[]> {
  const picked: Prisma.JobWhereInput = { OR: [{ status: { in: ['SAVED', 'APPLIED'] } }, ...(targetKeys.length > 0 ? [{ employerKey: { in: [...targetKeys] } }] : [])] };
  const jobs = await prisma.job.findMany({
    where: await visible({ AND: [OPEN_JOB, { employerKey: { not: null } }, picked] }),
    select: JOB_SELECT,
    orderBy: [{ fetchedAt: 'desc' }, { id: 'desc' }],
    take: LACKING_SCAN,
  });
  const keys = [...new Set(jobs.map((j) => j.employerKey).filter((k): k is string => k !== null))];
  const research = await researchCounts(keys, now);
  const researched = new Set([...research].filter(([, r]) => r.current > 0).map(([k]) => k));
  return jobsLackingResearch(jobs, researched, new Set(targetKeys)).slice(0, limit);
}

/** The target that holds a company, if any. */
async function targetFor(key: string): Promise<{ id: number } | null> {
  return prisma.targetCompany.findUnique({ where: { employerKey: key }, select: { id: true } });
}

const isUniqueViolation = (err: unknown): boolean => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';

async function takenBy(key: string, except: number | null): Promise<TargetError | null> {
  const other = await targetFor(key);
  return other && other.id !== except ? new TargetError('the company is already a target', 'taken', other.id) : null;
}

export async function createTarget(fields: TargetFields, key: string): Promise<TargetRow> {
  const taken = await takenBy(key, null);
  if (taken) throw taken;
  if ((await prisma.targetCompany.count()) >= MAX_TARGETS) throw new TargetError('too many targets', 'full');
  try {
    const row = await prisma.targetCompany.create({ data: { ...fields, employerKey: key } });
    await recordEvent({ actor: 'user', action: 'target.created', entityType: 'target_company', entityId: row.id, details: { interest: row.interest, priority: row.priority } });
    return rowOf(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw (await takenBy(key, null)) ?? new TargetError('the company is already a target', 'taken');
    throw err;
  }
}

export async function editTarget(id: number, fields: TargetFields, key: string, expectedVersion: number): Promise<TargetRow> {
  const current = await prisma.targetCompany.findUnique({ where: { id } });
  if (!current) throw new TargetError(`target ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new TargetError('the target changed since this page was opened', 'stale');
  const taken = await takenBy(key, id);
  if (taken) throw taken;
  const done = await prisma.targetCompany.updateMany({ where: { id, version: expectedVersion }, data: { ...fields, employerKey: key, version: { increment: 1 } } });
  if (done.count === 0) throw new TargetError('the target changed since this page was opened', 'stale');
  const changed = (['interest', 'priority'] as const).filter((f) => fields[f] !== current[f]);
  await recordEvent({
    actor: 'user',
    action: 'target.edited',
    entityType: 'target_company',
    entityId: id,
    beforeRef: `v${expectedVersion}`,
    afterRef: `v${expectedVersion + 1}`,
    details: changed.length > 0 ? Object.fromEntries(changed.map((f) => [f, fields[f]])) : undefined,
  });
  return rowOf((await prisma.targetCompany.findUnique({ where: { id } }))!);
}

/** The target only: its company's jobs, research, contacts and follow-ups stay. */
export async function deleteTarget(id: number): Promise<boolean> {
  const done = await prisma.targetCompany.deleteMany({ where: { id } });
  if (done.count === 0) return false;
  await recordEvent({ actor: 'user', action: 'target.deleted', entityType: 'target_company', entityId: id });
  return true;
}
