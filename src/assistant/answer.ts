import type { CompanyMatch } from './match';
import type { ForeignLanguage, Intent, ParsedQuestion } from './intent';
import type { JobRow, WaitingRow } from './tools';

/*
 * What the assistant does with a question once it is read (ADR 1084), pure.
 * `decide` picks one of a handful of plans from the question, the companies
 * it names and the conversation so far; the builders below turn the records
 * the plan read into what the page shows. Nothing here invents: every value
 * shown is a stored one or a count / a difference of days computed from
 * stored ones, and the view says which. A plan that cannot be made with
 * confidence asks (options) or says it found nothing.
 */

/** What the conversation carries from one answer to the next: the job in focus, the options offered, the last intent. */
export interface ConversationContext {
  focus: number | null;
  options: number[];
  intent: Intent | null;
}

export const EMPTY_CONTEXT: ConversationContext = { focus: null, options: [], intent: null };

/** The longest list of options an answer offers; the rest are counted. */
export const MAX_OPTIONS = 6;
/** The waiting threshold when the question gives none. */
const DEFAULT_WAIT_DAYS = 14;

export type Plan =
  | { kind: 'job'; intent: 'status' | 'timeline' | 'prep'; jobId: number; via: 'company' | 'context' | 'pick' | 'page'; match: CompanyMatch | null }
  | { kind: 'options'; intent: 'status' | 'timeline' | 'prep'; reason: 'several' | 'onlyFound'; matches: CompanyMatch[] }
  | { kind: 'waiting'; days: number; stated: boolean }
  | { kind: 'period'; from: string; to: string; sectorWords: string[] }
  | { kind: 'noCompany'; intent: Intent | null }
  | { kind: 'unclear' }
  /** Asked in a language the assistant does not read questions in. */
  | { kind: 'language'; language: ForeignLanguage }
  /** Asked to act (send, apply, change): the assistant only reads. `jobId` links the one job the question named, if any. */
  | { kind: 'refused'; jobId: number | null }
  /** Asked for advice or a prediction: nothing on record answers that. */
  | { kind: 'unsupported' }
  /** Interviews and calls ahead: all, at the companies named, or for the job in focus. */
  | { kind: 'upcoming'; keys: string[] | null; jobId: number | null }
  /** Open follow-up tasks: all, or at the companies named. */
  | { kind: 'tasks'; keys: string[] | null }
  /** Saved jobs not applied to, narrowed by the companies, the arrangement or a listed salary the question names. */
  | { kind: 'saved'; keys: string[] | null; workplace: ParsedQuestion['workplace']; salary: ParsedQuestion['salary'] }
  /** Every job the person worked on at the companies named, listed with its status. */
  | { kind: 'companyJobs'; matches: CompanyMatch[] };

/** The intents that are about one job. */
const JOB_INTENTS = new Set<Intent>(['status', 'timeline', 'prep']);

/**
 * The plan for a question. `matched` are the companies the question names,
 * `jobsAt` the jobs at them (engaged first), `period` the days a named period
 * covers. A question that names no company and no period, but asks about a
 * job, reads the job in focus; with no focus it is asked back.
 */
export function decide(input: {
  q: ParsedQuestion;
  context: ConversationContext;
  matched: CompanyMatch[];
  jobsAt: JobRow[];
  period: { from: string; to: string } | null;
  pageJob: number | null;
}): Plan {
  const { q, context, matched, jobsAt } = input;
  if (q.foreign !== null) return { kind: 'language', language: q.foreign };
  const engagedAt = jobsAt.filter((j) => j.engaged);
  if (q.writeRequest) return { kind: 'refused', jobId: engagedAt.length === 1 ? engagedAt[0]!.id : null };
  if (q.pick !== null && context.options.length > 0) {
    const jobId = context.options[q.pick - 1];
    if (jobId !== undefined) return { kind: 'job', intent: jobIntent(context.intent), jobId, via: 'pick', match: null };
  }
  if (q.advice) return { kind: 'unsupported' };
  if (q.intent === 'waiting') return { kind: 'waiting', days: q.waitDays ?? DEFAULT_WAIT_DAYS, stated: q.waitDays !== null };
  const keys = matched.length > 0 ? [...new Set(matched.map((m) => m.key))] : null;
  const focusNow = input.pageJob ?? context.focus;
  if (q.intent === 'upcoming') return { kind: 'upcoming', keys, jobId: keys === null && q.refersBack ? focusNow : null };
  if (q.intent === 'tasks') return { kind: 'tasks', keys };
  if (q.intent === 'saved' || (q.intent === null && q.workplace !== null && matched.length === 0)) return { kind: 'saved', keys, workplace: q.workplace, salary: q.salary };
  if (q.intent === 'list') return matched.length > 0 ? { kind: 'companyJobs', matches: matched } : { kind: 'noCompany', intent: 'list' };
  const intent = jobIntent(q.intent ?? (matched.length > 0 ? 'status' : null) ?? (q.refersBack ? context.intent : null));
  if (matched.length > 0) {
    const engaged = jobsAt.filter((j) => j.engaged);
    // A period narrows the jobs to the ones something happened in it, and is only ever offered, never picked.
    if (input.period) return { kind: 'period', from: input.period.from, to: input.period.to, sectorWords: q.sectorWords };
    if (engaged.length === 1) return { kind: 'job', intent, jobId: engaged[0]!.id, via: 'company', match: matched[0]! };
    if (engaged.length > 1) return { kind: 'options', intent, reason: 'several', matches: matched };
    if (jobsAt.length > 0) return { kind: 'options', intent, reason: 'onlyFound', matches: matched };
    return { kind: 'noCompany', intent: q.intent };
  }
  if (input.period) return { kind: 'period', from: input.period.from, to: input.period.to, sectorWords: q.sectorWords };
  const focus = input.pageJob ?? context.focus;
  const asksAboutAJob = q.intent !== null && JOB_INTENTS.has(q.intent);
  if (focus !== null && (q.refersBack || asksAboutAJob)) return { kind: 'job', intent, jobId: focus, via: input.pageJob !== null && context.focus === null ? 'page' : 'context', match: null };
  if (q.sectorWords.length > 0) return { kind: 'noCompany', intent: q.intent };
  if (q.intent !== null) return { kind: 'noCompany', intent: q.intent };
  return { kind: 'unclear' };
}

function jobIntent(intent: Intent | null): 'status' | 'timeline' | 'prep' {
  return intent === 'timeline' || intent === 'prep' ? intent : 'status';
}

const DAY_MS = 86_400_000;

/** Whole days from one YYYY-MM-DD to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY_MS);
}

export interface WaitingItem {
  row: WaitingRow;
  /** The day counted from, and what it was. */
  since: string;
  sinceWhat: 'applied' | 'stage' | 'inbound';
  days: number;
}

export interface WaitingView {
  days: number;
  stated: boolean;
  waiting: WaitingItem[];
  /** Marked Applied with no application date: the wait cannot be counted, so they are listed apart. */
  undated: WaitingRow[];
  /** Open applications that moved inside the threshold, or have an interview ahead: not waiting by this rule. */
  recent: number;
}

/**
 * Applications waiting for an answer: applied, not at an exit, no offer, no
 * interview ahead, and nothing heard or moved for more than `days`. The wait
 * counts from the LATEST of the application date (Job.appliedAt), a stage
 * move after it, and an inbound message logged from a contact. `today` is
 * the dashboard zone's day; an application date is an instant, filed under
 * its day in that zone by the caller (`dayOf`).
 */
export function waitingView(rows: readonly WaitingRow[], days: number, stated: boolean, today: string, dayOf: (d: Date) => string): WaitingView {
  const waiting: WaitingItem[] = [];
  const undated: WaitingRow[] = [];
  let recent = 0;
  for (const row of rows) {
    if (row.appliedAt === null) {
      undated.push(row);
      continue;
    }
    const candidates: { day: string; what: WaitingItem['sinceWhat'] }[] = [{ day: dayOf(row.appliedAt), what: 'applied' }];
    if (row.lastMove && row.lastMove > candidates[0]!.day) candidates.push({ day: row.lastMove, what: 'stage' });
    if (row.lastInbound && row.lastInbound > candidates[0]!.day) candidates.push({ day: row.lastInbound, what: 'inbound' });
    const latest = candidates.reduce((a, b) => (b.day > a.day ? b : a));
    const waited = daysBetween(latest.day, today);
    if (row.upcomingInterview || waited <= days) {
      recent++;
      continue;
    }
    waiting.push({ row, since: latest.day, sinceWhat: latest.what, days: waited });
  }
  waiting.sort((a, b) => b.days - a.days || a.row.id - b.row.id);
  return { days, stated, waiting, undated, recent };
}

/**
 * The lines under a requirements heading in a posting, verbatim: what the
 * posting says it asks for, never a reading of it. Empty when no heading of
 * that kind is found, and the answer then says so instead of guessing.
 */
const REQ_HEADING = /^(?:#+\s*)?(requirements?|qualifications?|what you(?:'|’)?ll (?:bring|need)|what we(?:'|’)?re looking for|what you (?:bring|need|have)|you have|must[- ]haves?|about you|who you are|skills|דרישות(?: התפקיד| המשרה)?|כישורים(?: נדרשים)?|מה אנחנו מחפשים|מה צריך|דרישות חובה)(?![\p{L}])[^\n]{0,40}$/iu;
const ANY_HEADING = /^(?:#+\s*)?[^\n•\-*]{2,60}:\s*$/;
const MAX_REQUIREMENT_LINES = 12;
const MAX_LINE_CHARS = 240;

export function requirementLines(description: string): string[] {
  const lines = description.split(/\r?\n/).map((l) => l.trim());
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (line.length === 0) continue;
    const bare = line.replace(/[:：]\s*$/, '');
    if (REQ_HEADING.test(bare) || REQ_HEADING.test(line)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    const bullet = /^[•\-*·▪●]\s*/.test(line);
    if (!bullet && (ANY_HEADING.test(line) || (line.length < 50 && !/[.,;]/.test(line) && out.length > 0))) {
      // The next section's heading ends the list.
      if (out.length > 0) break;
      continue;
    }
    out.push(line.replace(/^[•\-*·▪●]\s*/, '').slice(0, MAX_LINE_CHARS));
    if (out.length >= MAX_REQUIREMENT_LINES) break;
  }
  return out;
}

/** A link the answer offers to check it: a page of this install, never an outside address. */
export interface Source {
  kind: 'job' | 'casefile' | 'contact' | 'interview' | 'applications' | 'followUps' | 'jobs' | 'board';
  href: string;
  /** Data (a title, a name) shown as written; null when the kind's own label is enough. */
  label: string | null;
}

export function jobSources(jobId: number, title: string): Source[] {
  return [
    { kind: 'job', href: `/jobs/${jobId}`, label: title },
    { kind: 'casefile', href: `/jobs/${jobId}/file`, label: null },
  ];
}

/** Only links that lead inside the dashboard: a path that starts with one slash and is a page of ours. */
export function safeSourceHref(href: string): boolean {
  return /^\/(jobs|contacts|interviews|applications|follow-ups|board)(\/[\w./?=&%-]*)?$/.test(href) && !href.startsWith('//');
}
