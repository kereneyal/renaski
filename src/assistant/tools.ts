import { prisma } from '../db';
import { companyForPage, employerKey } from '../employer';
import { loadCaseFile } from '../casefile/store';
import { TERMINAL_KEYS } from '../web/stage-config';
import type { KnownCompany } from './match';

/*
 * The assistant's read-only access to this install's records (ADR 1084).
 * The only file of the module that touches the database, and it only reads:
 * `assistant/tools.test.ts` fails it if a write appears. Each tool reads
 * what one kind of question needs and no more — never a resume, a contact's
 * email or phone, a credential or a transcript — and reports how many rows
 * it read, which is what the answer's trace keeps (never the rows).
 */

const ASSISTANT_TOOLS = ['known-companies', 'jobs-at-companies', 'job-file', 'waiting-applications', 'activity-between', 'jobs-by-id', 'upcoming-rounds', 'open-tasks', 'saved-jobs', 'dismissed-at-companies'] as const;
export type AssistantTool = (typeof ASSISTANT_TOOLS)[number];

export interface ToolCall {
  tool: AssistantTool;
  rows: number;
}

/** The ceiling on the rows any one list reads. */
const LIST_LIMIT = 50;
/** The jobs read when the question names no company the person worked on: only names, for the fallback. */
const FOUND_LIMIT = 2000;

/** A job the person has done something with: applied, saved, put on the board, talked about, scheduled. */
const ENGAGED = {
  OR: [
    { status: { in: ['APPLIED', 'SAVED'] as ('APPLIED' | 'SAVED')[] } },
    { pipelineStage: { not: null } },
    { appliedAt: { not: null } },
    { interactions: { some: {} } },
    { interviewRounds: { some: {} } },
    { tasks: { some: {} } },
  ],
};

const JOB_SELECT = {
  id: true,
  title: true,
  status: true,
  pipelineStage: true,
  appliedAt: true,
  fetchedAt: true,
  employer: true,
  employerKey: true,
  location: true,
  workplace: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  salaryPeriod: true,
  company: { select: { name: true, atsType: true } },
} as const;

export interface JobRow {
  id: number;
  title: string;
  company: string;
  companyKey: string | null;
  status: string;
  pipelineStage: string | null;
  appliedAt: Date | null;
  fetchedAt: Date;
  location: string;
  workplace: string;
  salary: { min: number | null; max: number | null; currency: string | null; period: string | null };
  engaged: boolean;
}

type SelectedJob = {
  id: number; title: string; status: string; pipelineStage: string | null; appliedAt: Date | null; fetchedAt: Date; employer: string | null; employerKey: string | null; location: string;
  workplace: string; salaryMin: number | null; salaryMax: number | null; salaryCurrency: string | null; salaryPeriod: string | null; company: { name: string; atsType: string };
};

function jobRow(j: SelectedJob, engaged: boolean): JobRow {
  const company = companyForPage(j.employer, j.company);
  return {
    id: j.id, title: j.title, company, companyKey: j.employerKey ?? employerKey(company), status: j.status, pipelineStage: j.pipelineStage, appliedAt: j.appliedAt, fetchedAt: j.fetchedAt, location: j.location,
    workplace: j.workplace, salary: { min: j.salaryMin, max: j.salaryMax, currency: j.salaryCurrency, period: j.salaryPeriod }, engaged,
  };
}

function add(map: Map<string, Set<string>>, name: string | null | undefined): void {
  if (!name) return;
  const key = employerKey(name);
  if (!key) return;
  const names = map.get(key) ?? new Set<string>();
  names.add(name);
  map.set(key, names);
}

/**
 * The companies the person worked on (engaged jobs, contacts, targets), and
 * apart from them every company a stored posting names, for a question about
 * one they only found.
 */
export async function knownCompanies(trace: ToolCall[]): Promise<{ engaged: KnownCompany[]; found: KnownCompany[] }> {
  const [jobs, contacts, targets, found] = await Promise.all([
    prisma.job.findMany({ where: ENGAGED, select: { employer: true, company: { select: { name: true, atsType: true } } }, take: FOUND_LIMIT }),
    prisma.contact.findMany({ where: { companyName: { not: null } }, select: { companyName: true }, take: FOUND_LIMIT }),
    prisma.targetCompany.findMany({ select: { name: true }, take: FOUND_LIMIT }),
    prisma.job.findMany({ where: { NOT: ENGAGED }, select: { employer: true, company: { select: { name: true, atsType: true } } }, orderBy: { fetchedAt: 'desc' }, take: FOUND_LIMIT }),
  ]);
  const engaged = new Map<string, Set<string>>();
  for (const j of jobs) add(engaged, companyForPage(j.employer, j.company));
  for (const c of contacts) add(engaged, c.companyName);
  for (const tc of targets) add(engaged, tc.name);
  const seen = new Map<string, Set<string>>();
  for (const j of found) add(seen, companyForPage(j.employer, j.company));
  const other = new Map([...seen].filter(([key]) => !engaged.has(key)));
  const list = (m: Map<string, Set<string>>): KnownCompany[] => [...m].map(([key, names]) => ({ key, names: [...names] }));
  trace.push({ tool: 'known-companies', rows: jobs.length + contacts.length + targets.length + found.length });
  return { engaged: list(engaged), found: list(other) };
}

/**
 * How many dismissed postings these companies have that the person never
 * worked on. `jobsAtCompanies` leaves them out, as /jobs does by default, so
 * without this count a company known only by turned-down postings would read
 * as a name the assistant does not know.
 */
export async function dismissedAtCompanies(keys: readonly string[], trace: ToolCall[]): Promise<number> {
  if (keys.length === 0) return 0;
  const n = await prisma.job.count({ where: { employerKey: { in: [...keys] }, NOT: ENGAGED, status: 'DISMISSED' } });
  trace.push({ tool: 'dismissed-at-companies', rows: n });
  return n;
}

export interface CompanyPerson {
  id: number;
  name: string;
  title: string | null;
  kind: string;
  companyKey: string | null;
}

/** The jobs at these companies, the ones worked on first, and the people the person keeps there (no email, no phone). */
export async function jobsAtCompanies(keys: readonly string[], trace: ToolCall[]): Promise<{ jobs: JobRow[]; people: CompanyPerson[] }> {
  if (keys.length === 0) return { jobs: [], people: [] };
  const [engaged, others, people] = await Promise.all([
    prisma.job.findMany({ where: { employerKey: { in: [...keys] }, ...ENGAGED }, select: JOB_SELECT, orderBy: [{ appliedAt: { sort: 'desc', nulls: 'last' } }, { fetchedAt: 'desc' }], take: LIST_LIMIT }),
    prisma.job.findMany({ where: { employerKey: { in: [...keys] }, NOT: ENGAGED, status: { not: 'DISMISSED' } }, select: JOB_SELECT, orderBy: { fetchedAt: 'desc' }, take: LIST_LIMIT }),
    prisma.contact.findMany({ where: { employerKey: { in: [...keys] } }, select: { id: true, name: true, title: true, kind: true, employerKey: true }, orderBy: { name: 'asc' }, take: LIST_LIMIT }),
  ]);
  trace.push({ tool: 'jobs-at-companies', rows: engaged.length + others.length + people.length });
  return {
    jobs: [...engaged.map((j) => jobRow(j, true)), ...others.map((j) => jobRow(j, false))],
    people: people.map((p) => ({ id: p.id, name: p.name, title: p.title, kind: p.kind, companyKey: p.employerKey })),
  };
}

/** The verbatim posting, the person's notes and the rounds' preparation, beside the case file (ADR 1030). */
export async function jobFile(jobId: number, trace: ToolCall[]) {
  const [file, extra, statusEvents] = await Promise.all([
    loadCaseFile(jobId),
    prisma.job.findUnique({ where: { id: jobId }, select: { description: true, applicationNotes: true, recruiterContact: true, location: true, postedAt: true, postedAtKnown: true } }),
    prisma.jobStatusEvent.findMany({ where: { jobId }, orderBy: { changedAt: 'asc' }, select: { fromStatus: true, toStatus: true, changedAt: true, source: true }, take: LIST_LIMIT }),
  ]);
  if (!file || !extra) {
    trace.push({ tool: 'job-file', rows: 0 });
    return null;
  }
  trace.push({ tool: 'job-file', rows: 1 + statusEvents.length + file.input.stageEvents.length + file.input.interactions.length + file.rounds.length });
  return { file, extra, statusEvents };
}

export type JobFileData = NonNullable<Awaited<ReturnType<typeof jobFile>>>;

export interface WaitingRow extends JobRow {
  /** The last stage move after applying, YYYY-MM-DD, if any. */
  lastMove: string | null;
  /** The last thing the company said, YYYY-MM-DD, if a contact's inbound message is logged. */
  lastInbound: string | null;
  /** When the status became Applied, for a row with no application date. */
  markedAppliedAt: Date | null;
  upcomingInterview: boolean;
}

/** Applications still open: applied, not at an exit, no offer. The arithmetic is answer.ts's. */
export async function waitingApplications(today: string, trace: ToolCall[]): Promise<WaitingRow[]> {
  const rows = await prisma.job.findMany({
    where: {
      OR: [{ status: 'APPLIED' }, { appliedAt: { not: null } }],
      NOT: { status: 'DISMISSED' },
      AND: [{ OR: [{ pipelineStage: null }, { pipelineStage: { notIn: [...TERMINAL_KEYS, 'offer'] } }] }, { offer: { is: null } }],
    },
    select: {
      ...JOB_SELECT,
      stageEvents: { where: { toStage: { not: null } }, orderBy: { occurredOn: 'desc' }, take: 1, select: { occurredOn: true } },
      interactions: { where: { direction: 'inbound' }, orderBy: { at: 'desc' }, take: 1, select: { at: true } },
      statusEvents: { where: { toStatus: 'APPLIED' }, orderBy: { changedAt: 'desc' }, take: 1, select: { changedAt: true } },
      interviewRounds: { where: { outcome: 'pending', scheduledAt: { gte: new Date(`${today}T00:00:00Z`) } }, take: 1, select: { id: true } },
    },
    orderBy: [{ appliedAt: { sort: 'asc', nulls: 'last' } }],
    take: 500,
  });
  trace.push({ tool: 'waiting-applications', rows: rows.length });
  const day = (d: Date | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
  return rows.map((j) => ({
    ...jobRow(j, true),
    lastMove: day(j.stageEvents[0]?.occurredOn),
    lastInbound: day(j.interactions[0]?.at),
    markedAppliedAt: j.statusEvents[0]?.changedAt ?? null,
    upcomingInterview: j.interviewRounds.length > 0,
  }));
}

export type ActivityKind = 'interaction' | 'applied' | 'stage' | 'interview' | 'task' | 'status';

export interface Activity {
  jobId: number;
  kind: ActivityKind;
  /** YYYY-MM-DD. */
  day: string;
  /** A contact's name for an interaction, a round's name for an interview; the person's own words, shown as data. */
  detail: string | null;
}

/**
 * What happened between two days, inclusive, job by job: a logged
 * conversation, an application, a stage move, an interview, a task done, a
 * status the person set. `from` / `to` are days in the dashboard's zone; an
 * instant is filed under its UTC day, which the answer says.
 */
export async function activityBetween(from: string, to: string, trace: ToolCall[]): Promise<{ activity: Activity[]; jobs: JobRow[] }> {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T23:59:59.999Z`);
  const [interactions, applied, stages, rounds, tasks, statuses] = await Promise.all([
    prisma.interaction.findMany({ where: { at: { gte: start, lte: end }, jobId: { not: null } }, select: { jobId: true, at: true, contact: { select: { name: true } } }, take: LIST_LIMIT }),
    prisma.job.findMany({ where: { appliedAt: { gte: start, lte: end } }, select: { id: true, appliedAt: true }, take: LIST_LIMIT }),
    prisma.jobStageEvent.findMany({ where: { occurredOn: { gte: start, lte: end } }, select: { jobId: true, occurredOn: true }, take: LIST_LIMIT }),
    prisma.interviewRound.findMany({ where: { scheduledAt: { gte: start, lte: end } }, select: { jobId: true, scheduledAt: true, name: true }, take: LIST_LIMIT }),
    prisma.task.findMany({ where: { doneAt: { gte: start, lte: end }, jobId: { not: null } }, select: { jobId: true, doneAt: true }, take: LIST_LIMIT }),
    prisma.jobStatusEvent.findMany({ where: { changedAt: { gte: start, lte: end }, source: 'manual' }, select: { jobId: true, changedAt: true }, take: LIST_LIMIT }),
  ]);
  const day = (d: Date): string => d.toISOString().slice(0, 10);
  const activity: Activity[] = [
    ...interactions.map((i) => ({ jobId: i.jobId!, kind: 'interaction' as const, day: day(i.at), detail: i.contact.name })),
    ...applied.map((j) => ({ jobId: j.id, kind: 'applied' as const, day: day(j.appliedAt!), detail: null })),
    ...stages.map((s) => ({ jobId: s.jobId, kind: 'stage' as const, day: day(s.occurredOn), detail: null })),
    ...rounds.map((r) => ({ jobId: r.jobId, kind: 'interview' as const, day: day(r.scheduledAt!), detail: r.name })),
    ...tasks.map((x) => ({ jobId: x.jobId!, kind: 'task' as const, day: day(x.doneAt!), detail: null })),
    ...statuses.map((s) => ({ jobId: s.jobId, kind: 'status' as const, day: day(s.changedAt), detail: null })),
  ];
  const ids = [...new Set(activity.map((a) => a.jobId))];
  const jobs = ids.length === 0 ? [] : await prisma.job.findMany({ where: { id: { in: ids } }, select: JOB_SELECT });
  trace.push({ tool: 'activity-between', rows: activity.length + jobs.length });
  return { activity, jobs: jobs.map((j) => jobRow(j, true)) };
}

/** Jobs by id, for a pick among the options the last answer offered. */
export async function jobsByIds(ids: readonly number[], trace: ToolCall[]): Promise<JobRow[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.job.findMany({ where: { id: { in: [...ids] } }, select: JOB_SELECT });
  trace.push({ tool: 'jobs-by-id', rows: rows.length });
  const byId = new Map(rows.map((j) => [j.id, jobRow(j, true)]));
  return ids.map((id) => byId.get(id)).filter((j): j is JobRow => j !== undefined);
}

export interface RoundRow {
  id: number;
  jobId: number;
  jobTitle: string;
  company: string;
  name: string;
  kind: string;
  scheduledAt: Date | null;
  /** The person's own words about who they meet and what they prepared: shown as data. */
  interviewers: string | null;
  prep: string | null;
}

/**
 * Interview rounds still pending: the ones dated from `from` on, earliest
 * first, and apart from them the pending rounds with no date at all. Narrowed
 * to the companies named, or to one job.
 */
export async function upcomingRounds(from: Date, keys: readonly string[] | null, jobId: number | null, trace: ToolCall[]): Promise<{ dated: RoundRow[]; undated: RoundRow[] }> {
  const jobWhere = jobId !== null ? { id: jobId } : keys !== null ? { employerKey: { in: [...keys] } } : {};
  const select = { id: true, jobId: true, name: true, kind: true, scheduledAt: true, interviewers: true, prep: true, job: { select: { title: true, employer: true, company: { select: { name: true, atsType: true } } } } } as const;
  const [dated, undated] = await Promise.all([
    prisma.interviewRound.findMany({ where: { outcome: 'pending', scheduledAt: { gte: from }, job: jobWhere }, select, orderBy: { scheduledAt: 'asc' }, take: LIST_LIMIT }),
    prisma.interviewRound.findMany({ where: { outcome: 'pending', scheduledAt: null, job: jobWhere }, select, orderBy: { createdAt: 'desc' }, take: LIST_LIMIT }),
  ]);
  trace.push({ tool: 'upcoming-rounds', rows: dated.length + undated.length });
  const row = (r: (typeof dated)[number]): RoundRow => ({ id: r.id, jobId: r.jobId, jobTitle: r.job.title, company: companyForPage(r.job.employer, r.job.company), name: r.name, kind: r.kind, scheduledAt: r.scheduledAt, interviewers: r.interviewers, prep: r.prep });
  return { dated: dated.map(row), undated: undated.map(row) };
}

export interface TaskRow {
  id: number;
  title: string;
  /** YYYY-MM-DD, as stored (a date with no time). */
  dueOn: string;
  priority: string;
  jobId: number | null;
  jobTitle: string | null;
  company: string | null;
  contactId: number | null;
  contactName: string | null;
}

/** Follow-up tasks not done yet, the most overdue first, narrowed to the companies named. */
export async function openTasks(keys: readonly string[] | null, trace: ToolCall[]): Promise<TaskRow[]> {
  const where = keys === null ? { doneAt: null } : { doneAt: null, OR: [{ job: { employerKey: { in: [...keys] } } }, { contact: { employerKey: { in: [...keys] } } }] };
  const rows = await prisma.task.findMany({
    where,
    select: { id: true, title: true, dueOn: true, priority: true, jobId: true, contactId: true, job: { select: { title: true, employer: true, company: { select: { name: true, atsType: true } } } }, contact: { select: { name: true } } },
    orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
    take: LIST_LIMIT,
  });
  trace.push({ tool: 'open-tasks', rows: rows.length });
  return rows.map((x) => ({
    id: x.id, title: x.title, dueOn: x.dueOn.toISOString().slice(0, 10), priority: x.priority, jobId: x.jobId, jobTitle: x.job?.title ?? null,
    company: x.job ? companyForPage(x.job.employer, x.job.company) : null, contactId: x.contactId, contactName: x.contact?.name ?? null,
  }));
}

/** Jobs saved and not applied to, newest first, narrowed to the companies named. */
export async function savedJobs(keys: readonly string[] | null, trace: ToolCall[]): Promise<JobRow[]> {
  const rows = await prisma.job.findMany({
    where: { status: 'SAVED', appliedAt: null, ...(keys === null ? {} : { employerKey: { in: [...keys] } }) },
    select: JOB_SELECT,
    orderBy: { fetchedAt: 'desc' },
    take: LIST_LIMIT,
  });
  trace.push({ tool: 'saved-jobs', rows: rows.length });
  return rows.map((j) => jobRow(j, true));
}
