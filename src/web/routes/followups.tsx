/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { prisma } from '../../db';
import { companyForPage } from '../../employer';
import {
  filterFollowUps,
  groupFollowUps,
  parseFollowUpFilters,
  priorityOf,
  suggestFollowUps,
  weekView,
  type ContactThread,
  type FollowUp,
  type QuietJob,
} from '../../followups/model';
import { clearFlashCookie, parseFlashCookie } from '../flash';
import { dayIn } from '../applications-export';
import { displayZone } from '../display-zone';
import { TERMINAL_KEYS } from '../stage-config';
import { dayOf } from '../today';
import { FollowUpsPage } from '../pages/follow-ups';

// ADR 1033: the follow-up planner — every task (ADR 1010) with its priority,
// the job and the contact it is about, filtered, as a list or a week, and the
// follow-ups nobody wrote yet offered as suggestions. Reads only; the forms
// post to the task routes in today.tsx. Nothing is sent or booked anywhere.
export const followUpsRoute = new Hono();

const SELECT_LIMIT = 200;

async function loadFollowUps(): Promise<FollowUp[]> {
  const rows = await prisma.task.findMany({
    orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      dueOn: true,
      priority: true,
      doneAt: true,
      job: { select: { id: true, title: true } },
      contact: { select: { id: true, name: true, doNotContact: true } },
    },
  });
  return rows.map((r) => ({ id: r.id, title: r.title, dueOn: dayOf(r.dueOn), priority: priorityOf(r.priority), done: r.doneAt !== null, job: r.job, contact: r.contact }));
}

/** Applications still open: the last day anything happened on each — applied, moved, talked about. */
async function loadQuietJobs(): Promise<QuietJob[]> {
  const jobs = await prisma.job.findMany({
    where: { status: 'APPLIED', OR: [{ pipelineStage: null }, { pipelineStage: { notIn: TERMINAL_KEYS } }] },
    select: {
      id: true,
      title: true,
      appliedAt: true,
      fetchedAt: true,
      employer: true,
      company: { select: { name: true, atsType: true } },
      stageEvents: { orderBy: { occurredOn: 'desc' }, take: 1, select: { occurredOn: true } },
      interactions: { orderBy: { at: 'desc' }, take: 1, select: { at: true } },
    },
  });
  return jobs.map((j) => {
    const days = [j.appliedAt ?? j.fetchedAt, j.stageEvents[0]?.occurredOn, j.interactions[0]?.at].filter((d): d is Date => d instanceof Date).map(dayOf);
    return { id: j.id, title: j.title, company: companyForPage(j.employer, j.company), lastActivity: days.sort().at(-1)! };
  });
}

async function loadThreads(): Promise<ContactThread[]> {
  const contacts = await prisma.contact.findMany({
    select: { id: true, name: true, doNotContact: true, interactions: { orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 1, select: { at: true, direction: true, jobId: true } } },
  });
  return contacts.map((c) => {
    const last = c.interactions[0];
    return { id: c.id, name: c.name, doNotContact: c.doNotContact, last: last ? { at: dayOf(last.at), direction: last.direction, jobId: last.jobId } : null };
  });
}

followUpsRoute.get('/follow-ups', async (c) => {
  const filters = parseFollowUpFilters(c.req.query());
  const [items, quiet, threads, jobs] = await Promise.all([
    loadFollowUps(),
    loadQuietJobs(),
    loadThreads(),
    prisma.job.findMany({ where: { status: { in: ['APPLIED', 'SAVED'] } }, orderBy: { id: 'desc' }, take: SELECT_LIMIT, select: { id: true, title: true } }),
  ]);
  const today = dayIn(new Date(), displayZone());
  const shown = filterFollowUps(items, filters);
  const open = items.filter((i) => !i.done);
  return c.html(
    <FollowUpsPage
      filters={filters}
      today={today}
      total={items.length}
      groups={groupFollowUps(shown, today)}
      week={filters.view === 'week' ? weekView(shown, today, filters.week) : null}
      suggestions={suggestFollowUps({ jobs: quiet, contacts: threads, open }, today)}
      jobs={jobs}
      contacts={threads.filter((t) => !t.doNotContact).map((t) => ({ id: t.id, name: t.name }))}
      flash={parseFlashCookie(c.req.header('cookie'))}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});
