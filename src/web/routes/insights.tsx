import { loadLocalFeedbackSummary } from '../../telemetry/feedback';
/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { prisma } from '../../db';
import { companyForPage, withoutMuted } from '../../employer';
import { mutedKeys } from '../../jobs/employer-store';
import { dayIn } from '../applications-export';
import { displayZone } from '../display-zone';
import { allStages, labelFor } from '../stage-config';
import { dayOf, type TaskItem } from '../today';
import { listActiveProfiles } from '../../profiles';
import { sourceLabel } from '../source-names';
import {
  actionQueue,
  breakdown,
  funnel,
  insightWindowStart,
  matchFloor,
  readInsightWindow,
  stageCounts,
  statusCounts,
  type InsightJob,
  type QueueCard,
} from '../insights';
import { InsightsPage } from '../pages/insights';
import { loadWeeklySummary } from '../weekly-source';
import { loadBoard } from './applications';

// ADR 1025: the insights hub. Reads only: nothing is sent, stored or asked of a model.
export const insightsRoute = new Hono();

const STATUS_ORDER = ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'DISMISSED'] as const;

insightsRoute.get('/insights', async (c) => {
  const now = new Date();
  const days = readInsightWindow(c.req.query('days'));
  const since = insightWindowStart(now, days);
  // The numbers link to /jobs, which hides a muted company's rows (ADR 0056): they count what it shows.
  const unmuted = withoutMuted(await mutedKeys()) ?? {};
  const [rows, events, forgottenRows, tasks, board, searches] = await Promise.all([
    prisma.job.findMany({
      where: { fetchedAt: { gte: since }, ...unmuted },
      select: {
        id: true,
        title: true,
        employer: true,
        employerKey: true,
        status: true,
        pipelineStage: true,
        fitScore: true,
        fetchedAt: true,
        appliedAt: true,
        liveness: true,
        offer: { select: { id: true } },
        company: { select: { name: true, atsType: true } },
      },
    }),
    prisma.jobStageEvent.findMany({
      where: { job: { fetchedAt: { gte: since }, ...unmuted }, toStage: { not: null } },
      select: { jobId: true, toStage: true },
    }),
    // A dismissed posting deleted a month on keeps only its key (#474): it was found, and nothing more is known.
    prisma.dismissedPosting.findMany({ where: { seenAt: { gte: since } }, select: { seenAt: true, company: { select: { atsType: true } } } }),
    prisma.task.findMany({
      where: { doneAt: null },
      orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true, dueOn: true, jobId: true, job: { select: { title: true } } },
    }),
    loadBoard(),
    listActiveProfiles(),
  ]);

  const reached = new Map<number, string[]>();
  for (const e of events) if (e.toStage) reached.set(e.jobId, [...(reached.get(e.jobId) ?? []), e.toStage]);
  const jobs: InsightJob[] = rows.map((r) => {
    const company = companyForPage(r.employer, r.company);
    return {
      id: r.id,
      title: r.title,
      company,
      companyKey: r.employerKey ?? `name:${company.toLowerCase()}`,
      source: r.company.atsType,
      status: r.status,
      pipelineStage: r.pipelineStage,
      fitScore: r.fitScore,
      fetchedAt: r.fetchedAt,
      appliedAt: r.appliedAt,
      stagesReached: [...(reached.get(r.id) ?? []), ...(r.pipelineStage ? [r.pipelineStage] : [])],
      hasOffer: r.offer !== null,
      liveness: r.liveness,
    };
  });

  const work = board.work;
  const workKeys = work.map((s) => s.key);
  const floor = matchFloor(searches.map((p) => p.minFitScore));
  const tracking = board.settings.applicationTrackingEnabled;
  const cards: QueueCard[] = tracking
    ? board.cards.map(({ job, stage, line }) => ({ id: job.id, title: job.title, company: companyForPage(job.employer, job.company), stage, line }))
    : [];
  const openTasks: TaskItem[] = tasks.map((r) => ({ id: r.id, title: r.title, dueOn: dayOf(r.dueOn), jobId: r.jobId, jobTitle: r.job?.title ?? null }));
  const today = dayIn(now, displayZone());
  const forgotten = forgottenRows.map((r) => ({ key: r.company.atsType, label: sourceLabel(r.company.atsType) }));
  const [weekly, feedbackSummary] = await Promise.all([loadWeeklySummary(now, today, displayZone(), unmuted), loadLocalFeedbackSummary(days)]);

  return c.html(
    <InsightsPage
      days={days}
      weekly={weekly}
      floor={floor}
      today={today}
      tracking={tracking}
      queue={actionQueue({ today, now, floor, tasks: openTasks, cards, candidates: jobs })}
      funnel={funnel(jobs, forgotten.length, floor, workKeys)}
      forgotten={forgotten.length}
      bySource={breakdown(jobs, (j) => ({ key: j.source, label: sourceLabel(j.source) }), floor, workKeys, forgotten)}
      byCompany={breakdown(jobs, (j) => ({ key: j.companyKey, label: j.company }), floor, workKeys)}
      statuses={statusCounts(jobs, STATUS_ORDER)}
      feedbackSummary={feedbackSummary}
      stages={stageCounts(
        jobs,
        allStages(work).map((s) => s.key),
      ).map((r) => ({ ...r, label: labelFor(work, r.stage) }))}
    />,
  );
});
