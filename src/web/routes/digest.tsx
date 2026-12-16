/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { JobStatus } from '../../generated/prisma/client';
import { prisma } from '../../db';
import { alertsOff } from '../../datasets/map';
import { companyForPage } from '../../employer';
import { dayIn } from '../applications-export';
import { displayZone } from '../display-zone';
import { buildDigest, readWindow, windowStart, type DigestPosting } from '../digest';
import { dayOf, type TaskItem } from '../today';
import { DigestPage } from '../pages/digest';

// ADR 1023: the local daily digest, drawn on the dashboard. Reads only; nothing
// is sent, stored or asked of a model.
export const digestRoute = new Hono();

digestRoute.get('/digest', async (c) => {
  const now = new Date();
  const days = readWindow(c.req.query('days'));
  const [jobs, tasks, watched] = await Promise.all([
    prisma.job.findMany({
      where: { status: { in: [JobStatus.NEW, JobStatus.ALERTED] }, fetchedAt: { gte: windowStart(now, days) } },
      select: {
        id: true,
        title: true,
        employer: true,
        location: true,
        fitScore: true,
        fetchedAt: true,
        companyId: true,
        company: { select: { name: true, atsType: true, sourceConfig: true } },
      },
    }),
    prisma.task.findMany({
      where: { doneAt: null },
      orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true, dueOn: true, jobId: true, job: { select: { title: true } } },
    }),
    prisma.company.findMany({ where: { watched: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  // A folder set to "No alerts" stays out of the recap, as the daily message does (#391).
  const postings: DigestPosting[] = jobs
    .filter((j) => !alertsOff(j.company))
    .map((j) => ({
      id: j.id,
      title: j.title,
      company: companyForPage(j.employer, j.company),
      companyId: j.companyId,
      location: j.location,
      fitScore: j.fitScore,
      fetchedAt: j.fetchedAt,
    }));
  const openTasks: TaskItem[] = tasks.map((r) => ({
    id: r.id,
    title: r.title,
    dueOn: dayOf(r.dueOn),
    jobId: r.jobId,
    jobTitle: r.job?.title ?? null,
  }));
  const today = dayIn(now, displayZone());
  const digest = buildDigest({ today, postings, tasks: openTasks, watched });
  return c.html(<DigestPage digest={digest} days={days} today={today} />);
});
