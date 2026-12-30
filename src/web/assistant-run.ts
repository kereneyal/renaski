import { z } from 'zod';
import { companyForPage } from '../employer';
import { getSettings } from '../settings';
import { localEmployerAliases } from '../speakapp/employer-aliases';
import { parseQuestion, periodDays, SECTOR_NAME_WORDS, type ForeignLanguage, type ParsedQuestion } from '../assistant/intent';
import { matchCompanies, type CompanyMatch, type KnownCompany } from '../assistant/match';
import {
  decide,
  EMPTY_CONTEXT,
  MAX_OPTIONS,
  requirementLines,
  waitingView,
  type ConversationContext,
  type Plan,
  type WaitingView,
} from '../assistant/answer';
import {
  activityBetween,
  jobFile,
  jobsAtCompanies,
  jobsByIds,
  knownCompanies,
  dismissedAtCompanies,
  openTasks,
  savedJobs,
  upcomingRounds,
  waitingApplications,
  type Activity,
  type CompanyPerson,
  type JobRow,
  type RoundRow,
  type TaskRow,
  type ToolCall,
} from '../assistant/tools';
import { caseView, type CaseView, type StageName } from './casefile-view';
import { allStages, parseStageConfig } from './stage-config';
import { statusLabel } from './format';
import { dayIn } from './applications-export';
import { displayZone } from './display-zone';
import { currentLocale } from '../i18n/locale';
import { logger } from '../logger';
import type { JobStatus } from '../generated/prisma/client';

/*
 * One question in, one answer out (ADR 1084): the question read
 * (assistant/intent.ts), the companies it names matched against the ones
 * this install knows (assistant/match.ts), a plan made (assistant/answer.ts)
 * and the records the plan needs read through the read-only tools
 * (assistant/tools.ts). No model is asked and nothing is written: the reply
 * is the stored records, worded by the same functions the case file uses.
 * The log line keeps the plan, the tools called and their row counts —
 * never the question, a name or a value.
 */

const ContextSchema = z.object({
  focus: z.number().int().positive().nullable().catch(null),
  options: z.array(z.number().int().positive()).max(MAX_OPTIONS).catch([]),
  intent: z.enum(['status', 'timeline', 'prep', 'waiting', 'find', 'upcoming', 'tasks', 'saved', 'list']).nullable().catch(null),
});

/** The conversation's state as the form carries it back: a JSON field, read with zod, anything else forgotten. */
export function readContext(raw: unknown): ConversationContext {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2000) return EMPTY_CONTEXT;
  try {
    const parsed = ContextSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : EMPTY_CONTEXT;
  } catch {
    return EMPTY_CONTEXT;
  }
}

export interface Understood {
  intent: ParsedQuestion['intent'];
  companies: CompanyMatch[];
  period: { from: string; to: string } | null;
  waitDays: number | null;
}

export interface JobAnswer {
  kind: 'job';
  intent: 'status' | 'timeline' | 'prep';
  via: Extract<Plan, { kind: 'job' }>['via'];
  view: CaseView;
  stageName: StageName;
  /** Days in the dashboard's zone. */
  appliedDay: string | null;
  foundDay: string;
  statusEvents: { from: string; to: string; at: Date; manual: boolean }[];
  people: CompanyPerson[];
  recruiterContact: string | null;
  notes: string | null;
  requirements: string[];
  /** Other jobs the person worked on at the same company: named so nothing is mixed up. */
  siblings: JobRow[];
}

export interface OptionsAnswer {
  kind: 'options';
  reason: 'several' | 'onlyFound' | 'period';
  jobs: (JobRow & { activity?: Activity[] })[];
  more: number;
}

/** The longest list an answer shows; the rest are counted. */
const MAX_LIST = 20;

export interface SavedAnswer {
  kind: 'saved';
  jobs: JobRow[];
  more: number;
  workplace: ParsedQuestion['workplace'];
  salary: ParsedQuestion['salary'];
  /** Saved jobs left out by an arrangement filter because their arrangement is not stored. */
  unknownWorkplace: number;
}

export type Body =
  | JobAnswer
  | OptionsAnswer
  | SavedAnswer
  | { kind: 'companyJobs'; jobs: JobRow[]; more: number }
  | { kind: 'upcoming'; items: RoundRow[]; undated: RoundRow[]; scope: 'all' | 'companies' | 'job' }
  | { kind: 'tasks'; items: TaskRow[]; today: string }
  | { kind: 'refused'; jobId: number | null }
  | { kind: 'unsupported' }
  | { kind: 'language'; language: ForeignLanguage }
  | { kind: 'waiting'; view: WaitingView }
  | { kind: 'periodEmpty' }
  | { kind: 'noCompany'; words: string[]; sector: boolean }
  | { kind: 'onlyDismissed'; company: string; key: string; count: number }
  | { kind: 'gone' }
  | { kind: 'unclear' };

export interface Reply {
  question: string;
  understood: Understood;
  body: Body;
  context: ConversationContext;
  trace: ToolCall[];
}

async function stageNamer(): Promise<StageName> {
  const settings = await getSettings();
  const stages = allStages(parseStageConfig(settings.pipelineStages));
  return (key) => (key === null ? null : (stages.find((s) => s.key === key)?.label ?? key));
}

/** Companies whose name carries a sector word the question used ("bank"): a reading of the name, labelled so. */
function sectorMatches(sectorWords: readonly string[], companies: readonly KnownCompany[]): CompanyMatch[] {
  if (sectorWords.length === 0) return [];
  const out: CompanyMatch[] = [];
  for (const c of companies) {
    const word = sectorWords.find((w) => (SECTOR_NAME_WORDS[w] ?? [w]).some((part) => c.names.some((n) => new RegExp(`(^|[^\\p{L}])${part}`, 'iu').test(n))));
    if (word) out.push({ key: c.key, name: c.names[0] ?? c.key, how: 'sector', word });
  }
  return out;
}

/** Words that never single out one option by its title. */
const PICK_STOP = new Set(['the', 'one', 'role', 'job', 'position', 'that', 'this', 'with', 'what', 'about', 'משרה', 'המשרה', 'תפקיד', 'התפקיד', 'אותה', 'אותו', 'הזאת', 'הזו', 'הזה']);

/** A pick among the options by a word of one title ("the frontend one"): the option's number, or null when no single title carries it. */
function pickByTitle(words: readonly string[], options: readonly JobRow[]): number | null {
  const wanted = words.filter((w) => w.length >= 4 && !PICK_STOP.has(w));
  if (wanted.length === 0) return null;
  const hits = options.map((o, i) => ({ i, title: o.title.toLowerCase().split(/[^\p{L}\p{N}]+/u) })).filter((o) => wanted.some((w) => o.title.includes(w)));
  return hits.length === 1 ? hits[0]!.i + 1 : null;
}

async function jobAnswer(plan: Extract<Plan, { kind: 'job' }>, trace: ToolCall[], stageName: StageName, today: string): Promise<JobAnswer | null> {
  const data = await jobFile(plan.jobId, trace);
  if (!data) return null;
  const zone = displayZone();
  const { file, extra, statusEvents } = data;
  const view = caseView(file, { company: companyForPage(file.job.employer, file.job.company), statusText: statusLabel(file.job.status as JobStatus), stageName, today });
  const at = file.job.employerKey ? await jobsAtCompanies([file.job.employerKey], trace) : { jobs: [], people: [] };
  return {
    kind: 'job',
    intent: plan.intent,
    via: plan.via,
    view,
    stageName,
    appliedDay: file.job.appliedAt ? dayIn(file.job.appliedAt, zone) : null,
    foundDay: dayIn(file.job.fetchedAt, zone),
    statusEvents: statusEvents.map((e) => ({ from: e.fromStatus, to: e.toStatus, at: e.changedAt, manual: e.source === 'manual' })),
    people: at.people,
    recruiterContact: extra.recruiterContact,
    notes: extra.applicationNotes,
    requirements: plan.intent === 'prep' ? requirementLines(extra.description) : [],
    siblings: at.jobs.filter((j) => j.engaged && j.id !== plan.jobId),
  };
}

/**
 * A company the question named, with no posting to offer: say it holds only
 * dismissed ones when it does, never that the name is unknown.
 */
async function noJobsBody(matched: CompanyMatch[], words: string[], sector: boolean, trace: ToolCall[]): Promise<Body> {
  if (matched.length > 0) {
    const keys = [...new Set(matched.map((m) => m.key))];
    const count = await dismissedAtCompanies(keys, trace);
    if (count > 0) return { kind: 'onlyDismissed', company: matched[0]!.name, key: matched[0]!.key, count };
  }
  return { kind: 'noCompany', words, sector };
}

/** Answer one question. `pageJob` is the job the assistant was opened from (`?job=`), if any. */
export async function answerQuestion(question: string, context: ConversationContext, pageJob: number | null = null): Promise<Reply> {
  const trace: ToolCall[] = [];
  const zone = displayZone();
  const today = dayIn(new Date(), zone);
  let q = parseQuestion(question);
  const period = q.period ? periodDays(q.period, today, currentLocale() === 'he') : null;
  const known = await knownCompanies(trace);
  const aliases = localEmployerAliases().aliases;
  let matched = matchCompanies(q.words, known.engaged, aliases);
  if (matched.length === 0) matched = matchCompanies(q.words, known.found, aliases).filter((m) => m.how !== 'sounds' && m.how !== 'typo');
  if (matched.length === 0) matched = sectorMatches(q.sectorWords, known.engaged);
  if (q.pick === null && matched.length === 0 && context.options.length > 0 && q.foreign === null && !q.writeRequest) {
    const pick = pickByTitle(q.words, await jobsByIds(context.options, trace));
    if (pick !== null) q = { ...q, pick };
  }
  const keys = [...new Set(matched.map((m) => m.key))];
  const at = await jobsAtCompanies(keys, trace);
  const plan = decide({ q, context, matched, jobsAt: at.jobs, period, pageJob });
  // A question in a language it does not read is not said back as understood: a company it spotted would read as a reading.
  const understood: Understood = q.foreign ? { intent: null, companies: [], period: null, waitDays: null } : { intent: q.intent, companies: matched, period, waitDays: q.waitDays };
  const stageName = await stageNamer();

  let body: Body;
  let next: ConversationContext = { ...context, intent: q.intent ?? context.intent };
  switch (plan.kind) {
    case 'job': {
      const answer = await jobAnswer(plan, trace, stageName, today);
      body = answer ?? { kind: 'gone' };
      next = { focus: answer ? plan.jobId : null, options: [], intent: plan.intent };
      break;
    }
    case 'options': {
      const engaged = at.jobs.filter((j) => j.engaged);
      const jobs = plan.reason === 'several' ? engaged : at.jobs;
      body = { kind: 'options', reason: plan.reason, jobs: jobs.slice(0, MAX_OPTIONS), more: Math.max(0, jobs.length - MAX_OPTIONS) };
      next = { focus: null, options: jobs.slice(0, MAX_OPTIONS).map((j) => j.id), intent: plan.intent };
      break;
    }
    case 'waiting': {
      const rows = await waitingApplications(today, trace);
      body = { kind: 'waiting', view: waitingView(rows, plan.days, plan.stated, today, (d) => dayIn(d, zone)) };
      next = { focus: null, options: [], intent: 'waiting' };
      break;
    }
    case 'period': {
      const found = await activityBetween(plan.from, plan.to, trace);
      const restrict = keys.length > 0 ? new Set(keys) : null;
      const jobs = found.jobs
        .filter((j) => restrict === null || (j.companyKey !== null && restrict.has(j.companyKey)))
        .map((j) => ({ ...j, activity: found.activity.filter((a) => a.jobId === j.id).sort((a, b) => a.day.localeCompare(b.day)) }))
        .sort((a, b) => Number(b.activity.some((x) => x.kind === 'interaction')) - Number(a.activity.some((x) => x.kind === 'interaction')) || b.activity.length - a.activity.length);
      if (jobs.length === 0) {
        body = { kind: 'periodEmpty' };
        next = { focus: null, options: [], intent: q.intent ?? 'find' };
      } else {
        // Even a single job in the period is offered, never picked: a period is weak evidence.
        body = { kind: 'options', reason: 'period', jobs: jobs.slice(0, MAX_OPTIONS), more: Math.max(0, jobs.length - MAX_OPTIONS) };
        next = { focus: null, options: jobs.slice(0, MAX_OPTIONS).map((j) => j.id), intent: 'status' };
      }
      break;
    }
    case 'upcoming': {
      const rounds = await upcomingRounds(new Date(`${today}T00:00:00Z`), plan.keys, plan.jobId, trace);
      body = { kind: 'upcoming', items: rounds.dated, undated: rounds.undated, scope: plan.jobId !== null ? 'job' : plan.keys !== null ? 'companies' : 'all' };
      next = { focus: plan.jobId ?? context.focus, options: [], intent: 'upcoming' };
      break;
    }
    case 'tasks': {
      body = { kind: 'tasks', items: await openTasks(plan.keys, trace), today };
      next = { focus: null, options: [], intent: 'tasks' };
      break;
    }
    case 'saved': {
      const all = await savedJobs(plan.keys, trace);
      const byPlace = plan.workplace === null ? all : all.filter((j) => j.workplace === plan.workplace);
      const unknownWorkplace = plan.workplace === null ? 0 : all.filter((j) => j.workplace === 'UNKNOWN').length;
      const jobs = plan.salary === null ? byPlace : byPlace.filter((j) => j.salary.min !== null || j.salary.max !== null);
      body = { kind: 'saved', jobs: jobs.slice(0, MAX_LIST), more: Math.max(0, jobs.length - MAX_LIST), workplace: plan.workplace, salary: plan.salary, unknownWorkplace };
      next = { focus: null, options: jobs.slice(0, MAX_OPTIONS).map((j) => j.id), intent: 'status' };
      break;
    }
    case 'companyJobs': {
      const engaged = at.jobs.filter((j) => j.engaged);
      if (engaged.length === 0) {
        body = at.jobs.length > 0 ? { kind: 'options', reason: 'onlyFound', jobs: at.jobs.slice(0, MAX_OPTIONS), more: Math.max(0, at.jobs.length - MAX_OPTIONS) } : await noJobsBody(matched, q.words, false, trace);
        next = { focus: null, options: at.jobs.slice(0, MAX_OPTIONS).map((j) => j.id), intent: 'status' };
      } else {
        body = { kind: 'companyJobs', jobs: engaged.slice(0, MAX_LIST), more: Math.max(0, engaged.length - MAX_LIST) };
        next = { focus: engaged.length === 1 ? engaged[0]!.id : null, options: engaged.slice(0, MAX_OPTIONS).map((j) => j.id), intent: 'status' };
      }
      break;
    }
    case 'refused':
      body = { kind: 'refused', jobId: plan.jobId };
      break;
    case 'unsupported':
      body = { kind: 'unsupported' };
      break;
    case 'language':
      body = { kind: 'language', language: plan.language };
      next = context;
      break;
    case 'noCompany':
      body = await noJobsBody(matched, q.words, q.sectorWords.length > 0, trace);
      break;
    case 'unclear':
      body = { kind: 'unclear' };
      break;
  }
  logger.info({ plan: plan.kind, intent: q.intent, matchedBy: matched.map((m) => m.how), tools: trace }, 'assistant: answered');
  return { question: question.slice(0, 500), understood, body, context: next, trace };
}
