/*
 * The database half of the weekly recap (ADR 1043): gather the week's activity
 * timestamps and the current-state counts, then hand them to the pure
 * buildWeeklySummary. Impure (Prisma) and therefore not unit-tested — the pure
 * shaping it calls (weekly.ts) is, and the Insights page is covered by the
 * route smoke.
 *
 * Reads only. Nothing here is asked of a model, sent, or written.
 */

import { JobStatus, type Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { getActiveProfile, listActiveProfiles } from '../profiles';
import { matchFloor } from './insights';
import { loadTopMatches } from './shortlist-source';
import { buildWeeklySummary, WEEKLY_ACTIONS, weekStartDay, type WeeklySummary } from './weekly';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Top-scored rows the shortlist reads before ranking the week's few actions. */
const ACTION_SCAN = 12;
/** A document that stands for a tailored resume kept for THIS job. */
const SAVED_DOC: Prisma.JobDocumentWhereInput = { kind: 'resume', status: { in: ['approved', 'sent'] } };

/**
 * The weekly summary for the Insights page. `now` and `today` (the local day)
 * come from the route so the window matches every other dated surface;
 * `unmuted` is the muted-company clause the rest of the page already counts by.
 */
export async function loadWeeklySummary(now: Date, today: string, zone: string, unmuted: Prisma.JobWhereInput): Promise<WeeklySummary> {
  // A generous lower bound for the activity reads — the pure builder trims to
  // the exact week per local day, so a day of slack at the edges is harmless.
  const since = new Date(`${weekStartDay(today)}T00:00:00Z`);
  const safeSince = new Date(Math.min(since.getTime(), now.getTime() - WEEK_DAYS_SLACK_MS));
  const searches = await listActiveProfiles();
  const floor = matchFloor(searches.map((p) => p.minFitScore));

  // New matches that cleared the threshold, published this week — counted with
  // the very query the /jobs link reproduces, so the number is explorable.
  const matchesWhere: Prisma.JobWhereInput = {
    ...unmuted,
    status: { not: JobStatus.DISMISSED },
    postedAtKnown: true,
    postedAt: { gte: new Date(now.getTime() - WEEK_WINDOW_MS) },
    fitScore: { gte: floor },
  };

  // Open matches one step from ready: compared, over the floor, no tailored
  // file kept yet (mirrors readiness.ts's `resumeFileSaved`). No exact screen,
  // so no link — the actions below make it actionable.
  const almostReadyWhere: Prisma.JobWhereInput = {
    ...unmuted,
    status: { in: [JobStatus.NEW, JobStatus.ALERTED, JobStatus.SAVED] },
    fitScore: { gte: floor },
    resumeMatches: { some: { draft: false } },
    appliedResumeId: null,
    documents: { none: SAVED_DOC },
    OR: [{ pack: { is: null } }, { pack: { status: { not: 'ready' } } }],
  };

  const [matches, comparisons, packs, docs, tasks, almostReady, actions] = await Promise.all([
    prisma.job.count({ where: matchesWhere }),
    prisma.resumeMatch.findMany({
      where: { draft: false, createdAt: { gte: safeSince }, job: unmuted },
      select: { createdAt: true },
    }),
    prisma.applicationPack.findMany({
      where: { queuedAt: { gte: safeSince }, job: unmuted },
      select: { queuedAt: true },
    }),
    prisma.jobDocument.findMany({
      where: { kind: 'resume', createdAt: { gte: safeSince }, job: unmuted },
      select: { createdAt: true },
    }),
    prisma.task.findMany({
      where: { doneAt: { gte: safeSince } },
      select: { doneAt: true },
    }),
    prisma.job.count({ where: almostReadyWhere }),
    (async () => {
      const profile = await getActiveProfile();
      return loadTopMatches(profile ? { id: profile.id, minFitScore: profile.minFitScore } : null, unmuted, {
        scan: ACTION_SCAN,
        limit: WEEKLY_ACTIONS,
      });
    })(),
  ]);

  return buildWeeklySummary({
    today,
    zone,
    matches: { count: matches, href: `/jobs?posted=7d&minFit=${floor}` },
    comparisonAt: comparisons.map((r) => r.createdAt),
    // A pack and a kept resume document both stand for a tailored resume prepared this week.
    tailoredAt: [...packs.map((r) => r.queuedAt), ...docs.map((r) => r.createdAt)],
    tasksDoneAt: tasks.flatMap((r) => (r.doneAt ? [r.doneAt] : [])),
    almostReady: { count: almostReady, href: null },
    actions,
  });
}

const WEEK_WINDOW_MS = 7 * DAY_MS;
const WEEK_DAYS_SLACK_MS = 8 * DAY_MS;
