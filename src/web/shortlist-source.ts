/*
 * The database half of the shortlist: load the active search's strongest open
 * matches and shape them into ShortlistEntry[] for the pure buildShortlist.
 * Shared by the /jobs "Worth doing next" card and the Overview's "pick up where
 * you left off" card, so both read the same rows and the same next step.
 *
 * Impure (Prisma) and therefore not unit-tested — the pure shaping it calls
 * (jobs-shortlist.ts) is, and both pages are covered by the route smoke.
 */

import { JobStatus, type Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { companyOnPage } from '../employer';
import { readKeywords } from '../resume/prompts';
import { buildShortlist, unmetMustHaves, type ShortlistEntry, type ShortlistInput } from './jobs-shortlist';

/** The active search profile's floor, or null when no search is active. */
export interface ShortlistProfile {
  id: number;
  minFitScore: number;
}

/**
 * The strongest open matches for a search, as shortlist entries. `muteWhere` is
 * the muted-company clause (employer.ts:withoutMuted(keys) ?? {}); `scan` is how
 * many top-scored rows to read before ranking, `limit` how many to keep.
 */
export async function loadTopMatches(
  profile: ShortlistProfile | null,
  muteWhere: Prisma.JobWhereInput,
  opts: { scan: number; limit: number },
): Promise<ShortlistEntry[]> {
  if (!profile) return [];
  const scores = await prisma.jobScore.findMany({
    where: {
      profileId: profile.id,
      fitScore: { gte: profile.minFitScore },
      job: { status: { in: [JobStatus.NEW, JobStatus.ALERTED] }, ...muteWhere },
    },
    orderBy: { fitScore: 'desc' },
    take: opts.scan,
    select: {
      fitScore: true,
      locationMatch: true,
      techMatch: true,
      redFlags: true,
      priorityRulesApplied: true,
      job: { select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } },
    },
  });
  if (scores.length === 0) return [];
  const jobIds = scores.map((s) => s.job.id);
  // The latest comparison per scanned job — `distinct` over the newest-first
  // order keeps one row each. Its keywords carry the unmet must-haves.
  const latestKeywords = new Map<number, unknown>(
    (
      await prisma.resumeMatch.findMany({
        where: { jobId: { in: jobIds } },
        orderBy: { createdAt: 'desc' },
        distinct: ['jobId'],
        select: { jobId: true, keywords: true },
      })
    ).map((m) => [m.jobId, m.keywords]),
  );
  const rows: ShortlistInput[] = scores.map((s) => ({
    id: s.job.id,
    title: s.job.title,
    company: companyOnPage(s.job.employer, s.job.company).name,
    fitScore: s.fitScore,
    focusFloor: profile.minFitScore,
    locationMatch: s.locationMatch,
    techMatch: s.techMatch,
    redFlags: s.redFlags,
    priorityFlagged: s.priorityRulesApplied.length > 0,
    hasComparison: latestKeywords.has(s.job.id),
    mustHaveGaps: latestKeywords.has(s.job.id)
      ? unmetMustHaves(readKeywords(latestKeywords.get(s.job.id)), s.job.title)
      : [],
  }));
  return buildShortlist(rows, opts.limit);
}
