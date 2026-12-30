/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { prisma } from '../../db';
import { JobStatus } from '../../generated/prisma/client';
import { opportunityViewWhere } from '../opportunity-view';
import { t } from '../../i18n/t';
import { companyForPage, hiringName, withoutMuted } from '../../employer';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { jobHref, resolveJobTab } from '../job-tabs';
import { dayIn } from '../applications-export';
import { displayZone } from '../display-zone';
import { allStages, labelFor, parseStageConfig } from '../stage-config';
import { plannerBack } from '../../followups/model';
import { attention, dayOf, parseTaskEdit, parseTaskForm, timelineDays, TIMELINE_LIMIT, type CardItem, type TaskItem } from '../today';
import { TodayPage } from '../pages/today';
import { dayPart, greeting, greetingName, hourIn } from '../greeting';
import { loadGreetingNames } from '../greeting-source';
import { needsWelcome } from '../welcome-steps';
import { TimelinePage } from '../pages/timeline';
import { loadBoard } from './applications';
import { getSettings, getTelemetryConsent, skipWelcomeStep } from '../../settings';
import { loadSetupChecklist } from '../setup-checklist-store';
import os from 'node:os';
import { countBackups } from '../../backup/count';
import { RECOVERY_REMINDER_DONE, remindRecoveryCode } from '../../backup/listing';
import { dataDirFor } from '../../local/data-dir';
import { localInstall } from '../../local/install';
import { speakAppConnectionStatus } from '../../speakapp/connection';
import { getRefreshedAt, pendingInboxCount } from '../../speakapp/inbox-store';
import { speakAppRefreshFailed } from '../../speakapp/session';
import { upcomingRounds } from '../../interviews/store';
import { pendingApprovalCount } from '../../approvals/store';
import { mutedKeys } from '../../jobs/employer-store';
import { countReadyPacks, listReadyPacks } from '../../pack/store';
import { recommend, waiting, type UpcomingRound } from '../today-plan';
import { loadWeeklySummary } from '../weekly-source';
import { loadNextThings } from './overview';

// ADR 1010, 1054: what needs the person today, the follow-ups they set
// themselves, and every stage move as one timeline. Opening Today reads this
// machine's database and secret store and nothing else: no connector, no model,
// no engine probe (today-plan.test.ts holds the imports to that).
export const todayRoute = new Hono();

/** How far ahead Today lists interviews, and how many; Interviews holds the rest. */
const ROUND_DAYS = 14;
const ROUNDS_SHOWN = 4;
const PACKS_SHOWN = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

async function openTasks(jobId?: number): Promise<TaskItem[]> {
  const rows = await prisma.task.findMany({
    where: { doneAt: null, ...(jobId !== undefined ? { jobId } : {}) },
    orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true, dueOn: true, jobId: true, job: { select: { title: true } } },
  });
  return rows.map((r) => ({ id: r.id, title: r.title, dueOn: dayOf(r.dueOn), jobId: r.jobId, jobTitle: r.job?.title ?? null }));
}

/** A job's open follow-ups, for the rail on its page. */
export function openTasksForJob(jobId: number): Promise<TaskItem[]> {
  return openTasks(jobId);
}

/** One prep task on the readiness checklist: the person's own words, and whether it is ticked. */
export interface PrepTask {
  id: number;
  title: string;
  done: boolean;
}

/** How many already-done prep tasks the readiness card keeps in view, newest first. */
const PREP_DONE_SHOWN = 5;

/**
 * A job's prep tasks for the readiness checklist (criterion 2/4): every open
 * one and the most recently done, open first. The done ones stay visible so a
 * tick can be taken back (POST /tasks/:id/reopen); the full manager is the
 * rail's Follow-ups card.
 */
export async function prepTasksForJob(jobId: number): Promise<PrepTask[]> {
  const [open, done] = await Promise.all([
    prisma.task.findMany({
      where: { jobId, doneAt: null },
      orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true },
    }),
    prisma.task.findMany({
      where: { jobId, doneAt: { not: null } },
      orderBy: { doneAt: 'desc' },
      take: PREP_DONE_SHOWN,
      select: { id: true, title: true },
    }),
  ]);
  return [
    ...open.map((r) => ({ id: r.id, title: r.title, done: false })),
    ...done.map((r) => ({ id: r.id, title: r.title, done: true })),
  ];
}

async function renderToday(c: Context) {
  const settings = await getSettings();
  if (c.req.path === '/') {
    // The Overview's chart links live on as /progress (ADR 1054).
    if (c.req.query('range') !== undefined || c.req.query('stack') !== undefined) {
      return c.redirect(`/progress${new URL(c.req.url).search}`, 302);
    }
    if (needsWelcome(settings)) return c.redirect('/welcome', 303);
  }
  const unmuted = withoutMuted(await mutedKeys()) ?? {};
  const [connection, tasks, board, recordingsWaiting, refreshedAt, approvals, packs, packsTotal, firstSteps, unreviewed] = await Promise.all([
    speakAppConnectionStatus(),
    openTasks(),
    loadBoard(),
    pendingInboxCount(),
    getRefreshedAt(),
    pendingApprovalCount(),
    listReadyPacks(PACKS_SHOWN),
    countReadyPacks(),
    loadNextThings(unmuted),
    // The same count as the Unreviewed tab on /jobs, New ones only: a saved job has been looked at.
    prisma.job.count({ where: { status: JobStatus.NEW, ...(opportunityViewWhere({ view: 'unreviewed', explicitStatus: false, profileId: null, minFitScore: 0 }) ?? {}), ...unmuted } }),
  ]);
  const cards: CardItem[] = board.settings.applicationTrackingEnabled
    ? board.cards.map(({ job, stage, line }) => ({
        id: job.id,
        title: job.title,
        company: companyForPage(job.employer, job.company),
        stage,
        line,
      }))
    : [];
  const now = board.now;
  const zone = displayZone();
  const today = dayIn(now, zone);
  const [rounds, weekly, names, setupChecklist, activeSourcesCount, failingSourcesCount, telemetryConsent] = await Promise.all([
    upcomingRounds(now, new Date(now.getTime() + ROUND_DAYS * DAY_MS), ROUNDS_SHOWN),
    loadWeeklySummary(now, today, zone, unmuted),
    loadGreetingNames(),
    loadSetupChecklist(settings),
    prisma.company.count({ where: { active: true } }),
    prisma.company.count({ where: { active: true, consecutiveFailures: { gte: 3 } } }),
    getTelemetryConsent(),
  ]);
  const upcoming: UpcomingRound[] = rounds.flatMap((r) =>
    r.scheduledAt
      ? [{ id: r.id, name: r.name, jobTitle: r.job.title, company: hiringName(r.job.employer, r.job.company), scheduledAt: r.scheduledAt, prepared: r._count.prepPacks > 0 }]
      : [],
  );
  const sorted = attention(tasks, cards, today);
  const recordings = connection.connected ? recordingsWaiting : 0;
  return c.html(
    <TodayPage
      attention={sorted}
      today={today}
      trackingOn={board.settings.applicationTrackingEnabled}
      recommendation={recommend({ attention: sorted, rounds: upcoming, approvals, recordings, packs, matches: weekly.actions, firstSteps, unreviewed, now })}
      approvals={approvals}
      rounds={upcoming}
      waiting={waiting(packs, sorted.ready, weekly.actions)}
      packsTotal={packsTotal}
      weekly={weekly}
      speakApp={{ pending: recordings, refreshedAt, failed: speakAppRefreshFailed() }}
      fetchingEnabled={settings.fetchingEnabled}
      sourceHealth={{ active: activeSourcesCount, failing: failingSourcesCount }}
      setupChecklist={setupChecklist}
      backupReminder={remindRecoveryCode({
        // A folder listing only: Today opens no file and asks no secret store (ADR 1082, ADR 1054).
        backups: localInstall() ? countBackups(dataDirFor(process.platform, process.env, os.homedir())) : 0,
        dismissed: settings.welcomeSkipped.includes(RECOVERY_REMINDER_DONE),
      })}
      telemetryConsent={telemetryConsent}
      greeting={greeting(dayPart(hourIn(now, zone)), greetingName(names.typed, names.fromResume))}
      flash={parseFlashCookie(c.req.header('cookie'))}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
}

todayRoute.get('/', renderToday);
todayRoute.get('/today', renderToday);

todayRoute.post('/today/checklist/dismiss', async () => {
  await skipWelcomeStep('checklist');
  return flashRedirect('/today', 'ok', t('qs.checklist.dismiss'));
});

todayRoute.get('/applications/timeline', async (c) => {
  const settings = await getSettings();
  const work = parseStageConfig(settings.pipelineStages);
  const stages = allStages(work);
  const rows = await prisma.jobStageEvent.findMany({
    orderBy: [{ occurredOn: 'desc' }, { recordedAt: 'desc' }],
    take: TIMELINE_LIMIT,
    select: {
      jobId: true,
      fromStage: true,
      toStage: true,
      occurredOn: true,
      recordedAt: true,
      job: { select: { title: true, employer: true, company: { select: { name: true, atsType: true } } } },
    },
  });
  const days = timelineDays(
    rows.map((r) => ({
      jobId: r.jobId,
      jobTitle: r.job.title,
      company: companyForPage(r.job.employer, r.job.company),
      fromStage: r.fromStage,
      toStage: r.toStage,
      occurredOn: r.occurredOn,
      recordedAt: r.recordedAt,
    })),
  );
  // A stage the configuration no longer has keeps its key as its name.
  const stageName = (key: string | null): string | null =>
    key === null ? null : stages.some((s) => s.key === key) ? labelFor(work, key) : key;
  return c.html(<TimelinePage days={days} stageName={stageName} limited={rows.length === TIMELINE_LIMIT} />);
});

/** Where a task form goes back to: the planner as it was filtered, the interview round or job's tab it was acted on, else Today. */
function backTo(form: Record<string, unknown>, jobId: number | null): string {
  const planner = plannerBack(form.back);
  if (planner) return planner;
  // ADR 1047: a follow-up task acted on from its interview round returns there.
  if (form.from === 'round') {
    const roundId = idParam(form.roundId);
    if (Number.isFinite(roundId)) return `/interviews/${roundId}`;
  }
  if (form.from === 'job' && jobId !== null) return jobHref(jobId, resolveJobTab({ tab: typeof form.tab === 'string' ? form.tab : null }));
  return '/today';
}

todayRoute.post('/tasks', async (c) => {
  const form = await c.req.parseBody();
  const input = parseTaskForm(form);
  const jobId = input?.jobId ?? null;
  if (!input) {
    const named = idParam(form.jobId);
    return flashRedirect(backTo(form, Number.isFinite(named) ? named : null), 'err', t('today.taskInvalid'));
  }
  if (jobId !== null && !(await prisma.job.findUnique({ where: { id: jobId }, select: { id: true } }))) {
    return c.text(t('http.notFound'), 404);
  }
  const contactId = input.contactId ?? null;
  if (contactId !== null && !(await prisma.contact.findUnique({ where: { id: contactId }, select: { id: true } }))) {
    return c.text(t('http.notFound'), 404);
  }
  await prisma.task.create({
    data: { title: input.title, dueOn: new Date(`${input.dueOn}T00:00:00Z`), jobId, contactId, priority: input.priority },
  });
  return flashRedirect(backTo(form, jobId), 'ok', t('today.taskAdded'));
});

// ADR 1033: a follow-up moved to another day, or given another priority.
todayRoute.post('/tasks/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const task = await prisma.task.findUnique({ where: { id }, select: { jobId: true } });
  if (!task) return c.text(t('http.notFound'), 404);
  const edit = parseTaskEdit(form);
  if (!edit) return flashRedirect(backTo(form, task.jobId), 'err', t('today.taskInvalid'));
  await prisma.task.update({ where: { id }, data: { dueOn: new Date(`${edit.dueOn}T00:00:00Z`), priority: edit.priority } });
  return flashRedirect(backTo(form, task.jobId), 'ok', t('followups.saved'));
});

todayRoute.post('/tasks/:id/done', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const task = await prisma.task.findUnique({ where: { id }, select: { jobId: true } });
  if (!task) return c.text(t('http.notFound'), 404);
  await prisma.task.update({ where: { id }, data: { doneAt: new Date() } });
  return flashRedirect(backTo(form, task.jobId), 'ok', t('today.taskDone'));
});

// The reverse of done: a prep item checked by mistake, or one worth doing
// again, goes back to open (ADR 1010 — manual marks stay reversible). Local
// only; nothing is sent.
todayRoute.post('/tasks/:id/reopen', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const task = await prisma.task.findUnique({ where: { id }, select: { jobId: true } });
  if (!task) return c.text(t('http.notFound'), 404);
  await prisma.task.update({ where: { id }, data: { doneAt: null } });
  return flashRedirect(backTo(form, task.jobId), 'ok', t('today.taskReopened'));
});

todayRoute.post('/tasks/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const form = await c.req.parseBody();
  const task = await prisma.task.findUnique({ where: { id }, select: { jobId: true } });
  if (!task) return c.text(t('http.notFound'), 404);
  await prisma.task.delete({ where: { id } });
  return flashRedirect(backTo(form, task.jobId), 'ok', t('today.taskDeleted'));
});
