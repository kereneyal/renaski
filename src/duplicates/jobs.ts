import { prisma } from '../db';
import { companyForPage } from '../employer';
import type { DupJob } from './model';

// ADR 1034: the job rows duplicate review reads. Reads only — every write is
// duplicates/store.ts, which keeps the fingerprint out of its own text.

/** Rows found this long ago or later are reviewed; the cleanup deletes dismissed ones after 30 days anyway. */
const REVIEW_DAYS = 180;
const REVIEW_LIMIT = 5000;
const DAY_MS = 86_400_000;

export interface ReviewJob extends DupJob {
  company: string;
}

export async function loadReviewJobs(now: Date = new Date()): Promise<ReviewJob[]> {
  const rows = await prisma.job.findMany({
    where: { fetchedAt: { gte: new Date(now.getTime() - REVIEW_DAYS * DAY_MS) } },
    orderBy: { fetchedAt: 'desc' },
    take: REVIEW_LIMIT,
    select: {
      id: true,
      title: true,
      companyId: true,
      employer: true,
      employerKey: true,
      url: true,
      workplace: true,
      countries: true,
      descriptionSimhash: true,
      crossListedOfJobId: true,
      status: true,
      fetchedAt: true,
      company: { select: { name: true, atsType: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    companyId: r.companyId,
    source: r.company.name,
    company: companyForPage(r.employer, r.company),
    employerKey: r.employerKey,
    url: r.url,
    workplace: r.workplace,
    countries: r.countries,
    simhash: r.descriptionSimhash,
    crossListedOfJobId: r.crossListedOfJobId,
    status: r.status,
    fetchedAt: r.fetchedAt,
  }));
}

export async function loadByIds(ids: number[]): Promise<DupJob[]> {
  const rows = await prisma.job.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      title: true,
      companyId: true,
      employerKey: true,
      url: true,
      workplace: true,
      countries: true,
      descriptionSimhash: true,
      crossListedOfJobId: true,
      status: true,
      fetchedAt: true,
      company: { select: { name: true } },
    },
  });
  return rows.map((r) => ({ ...r, source: r.company.name, simhash: r.descriptionSimhash }));
}

