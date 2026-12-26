import type { Prisma, Job } from '../generated/prisma/client';
import { prisma } from '../db';
import { linkKey } from '../duplicates/model';
import type { EditPlan } from './manual-edits';
import { editData, type EditedJob } from './job-edit-data';
import type { StoredJobRef } from '../web/job-edit-form';

/*
 * The one write of "Edit job details" (ADR 1076). A correction goes into the
 * job's own columns, with the columns that follow them recomputed by code:
 * the employer key (mutes, the re-apply window), the description's
 * fingerprint (the dedupe scan), the apply-link flags (ADR 0023). The row's
 * id, its source, its status, its stage and everything that hangs off it —
 * applications, rounds, documents, letters, stories — are not touched, so a
 * correction is never read as a new job or a new application. The fit score
 * is left as it stood: `manualEdits.scorePendingSince` says it predates the
 * change until a re-score clears it.
 */

/** Write a correction; the caller has checked the page's base and the collisions. */
export async function saveJobEdit(job: EditedJob, plan: EditPlan, now = new Date()): Promise<Job> {
  return prisma.job.update({ where: { id: job.id }, data: editData(job, plan, now) });
}

/** The candidates a corrected job could collide with: the same address, or any job at the same employer. */
export async function collisionCandidates(job: StoredJobRef): Promise<StoredJobRef[]> {
  const host = job.url ? linkKey(job.url)?.split('/')[0] : undefined;
  const or: Prisma.JobWhereInput[] = [];
  if (host) or.push({ url: { contains: host, mode: 'insensitive' } });
  if (job.employerKey) or.push({ employerKey: job.employerKey });
  if (or.length === 0) return [];
  return prisma.job.findMany({
    where: { id: { not: job.id }, status: { not: 'DISMISSED' }, OR: or },
    select: { id: true, title: true, url: true, employerKey: true },
    take: 500,
  });
}
