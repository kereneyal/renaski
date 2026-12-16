/*
 * A job's case file (ADR 1030), pure: everything this install keeps about one
 * application, gathered into one view — where it stands, what happened when,
 * which resume and letters went with it, the approved answers to hand, the
 * people, the interview preparation, and the next steps. It reads what the
 * other modules stored and writes nothing; the next steps are suggestions
 * with a link, and none of them sends, submits or contacts anyone.
 */

/** A task done or an application quiet this long, with nothing on the calendar, asks for a follow-up. */
const FOLLOW_UP_DAYS = 7;
/** Interactions and timeline rows a page shows; the rest are counted. */
export const TIMELINE_LIMIT = 200;

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMINAL = new Set(['rejected', 'withdrawn', 'ghosted']);

export interface CaseJob {
  id: number;
  status: string;
  pipelineStage: string | null;
  fetchedAt: Date;
  alertedAt: Date | null;
  appliedAt: Date | null;
  /** The resume the application went out with, as the rail recorded it. */
  appliedResume: { name: string; version: number | null } | null;
}

export interface CaseStageEvent {
  fromStage: string | null;
  toStage: string | null;
  /** YYYY-MM-DD, the day it happened. */
  occurredOn: string;
}

export interface CaseTask {
  id: number;
  title: string;
  dueOn: string;
  doneAt: Date | null;
}

export interface CaseMatch {
  id: number;
  resumeName: string;
  resumeVersion: number;
  score: number;
  draft: boolean;
  createdAt: Date;
}

export interface CaseLetter {
  id: number;
  kind: string;
  gateVerdict: string;
  edited: boolean;
  createdAt: Date;
}

export interface CaseDocument {
  id: number;
  kind: string;
  version: number;
  name: string;
  status: string;
  createdAt: Date;
  approvedAt: Date | null;
  sentAt: Date | null;
}

export interface CasePack {
  status: string;
  finishedAt: Date | null;
  sentAt: Date | null;
}

export interface CaseInteraction {
  id: number;
  contactId: number;
  contactName: string;
  at: string;
  channel: string;
  direction: string;
  summary: string;
}

export interface CaseRound {
  id: number;
  name: string;
  kind: string;
  scheduledAt: Date | null;
  outcome: string;
  hasPrep: boolean;
}

export interface CaseOffer {
  status: string;
  decisionBy: string | null;
}

export interface CaseInput {
  job: CaseJob;
  stageEvents: readonly CaseStageEvent[];
  tasks: readonly CaseTask[];
  matches: readonly CaseMatch[];
  letters: readonly CaseLetter[];
  documents: readonly CaseDocument[];
  pack: CasePack | null;
  interactions: readonly CaseInteraction[];
  rounds: readonly CaseRound[];
  offer: CaseOffer | null;
}

export type CaseEvent =
  | { at: Date; kind: 'found' | 'alerted' | 'applied' }
  | { at: Date; kind: 'stage'; from: string | null; to: string | null }
  | { at: Date; kind: 'match'; score: number; resumeName: string; draft: boolean }
  | { at: Date; kind: 'letter'; gate: string }
  | { at: Date; kind: 'document'; move: 'kept' | 'approved' | 'sent'; name: string }
  | { at: Date; kind: 'interaction'; contactName: string; channel: string; direction: string }
  | { at: Date; kind: 'interview'; name: string; outcome: string }
  | { at: Date; kind: 'task-done'; title: string }
  | { at: Date; kind: 'pack'; status: string };

export type NextStep =
  | { kind: 'task'; taskId: number; title: string; dueOn: string; overdue: boolean; today: boolean }
  | { kind: 'decide-offer'; decisionBy: string | null }
  | { kind: 'prepare-interview'; roundId: number; name: string; at: Date | null }
  | { kind: 'review-pack' }
  | { kind: 'compare' }
  | { kind: 'letter' }
  | { kind: 'approve-documents'; count: number }
  | { kind: 'follow-up'; quietSince: string };

/** A YYYY-MM-DD day as the instant it starts, in UTC: the calendar columns are stored so. */
const dayStart = (day: string): Date => new Date(`${day}T00:00:00Z`);
/** Where a day-only event sorts: the end of its day, after what the system stamped that day (a move follows the finding). */
const dayEnd = (day: string): Date => new Date(`${day}T23:59:59Z`);
const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

/** Closed: dismissed, or at an exit of the board. A closed application gets no suggestion, only its own open tasks. */
export function isClosed(job: Pick<CaseJob, 'status' | 'pipelineStage'>): boolean {
  return job.status === 'DISMISSED' || (job.pipelineStage !== null && TERMINAL.has(job.pipelineStage));
}

/** Everything that happened, newest first. A day-only event sorts at the end of its day. */
export function caseTimeline(input: CaseInput): CaseEvent[] {
  const { job } = input;
  const events: CaseEvent[] = [{ at: job.fetchedAt, kind: 'found' }];
  if (job.alertedAt) events.push({ at: job.alertedAt, kind: 'alerted' });
  if (job.appliedAt) events.push({ at: job.appliedAt, kind: 'applied' });
  for (const e of input.stageEvents) events.push({ at: dayEnd(e.occurredOn), kind: 'stage', from: e.fromStage, to: e.toStage });
  for (const m of input.matches) events.push({ at: m.createdAt, kind: 'match', score: m.score, resumeName: m.resumeName, draft: m.draft });
  for (const l of input.letters) events.push({ at: l.createdAt, kind: 'letter', gate: l.gateVerdict });
  for (const d of input.documents) {
    events.push({ at: d.createdAt, kind: 'document', move: 'kept', name: d.name });
    if (d.approvedAt) events.push({ at: d.approvedAt, kind: 'document', move: 'approved', name: d.name });
    if (d.sentAt) events.push({ at: d.sentAt, kind: 'document', move: 'sent', name: d.name });
  }
  for (const i of input.interactions) events.push({ at: dayEnd(i.at), kind: 'interaction', contactName: i.contactName, channel: i.channel, direction: i.direction });
  for (const r of input.rounds) if (r.scheduledAt) events.push({ at: r.scheduledAt, kind: 'interview', name: r.name, outcome: r.outcome });
  for (const task of input.tasks) if (task.doneAt) events.push({ at: task.doneAt, kind: 'task-done', title: task.title });
  if (input.pack?.finishedAt) events.push({ at: input.pack.finishedAt, kind: 'pack', status: input.pack.status });
  return events.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** The last day anything happened on an application: what a follow-up counts from. */
function lastActivityDay(input: CaseInput): string | null {
  const days = [
    ...(input.job.appliedAt ? [dayOf(input.job.appliedAt)] : []),
    ...input.stageEvents.map((e) => e.occurredOn),
    ...input.interactions.map((i) => i.at),
    ...input.tasks.flatMap((task) => (task.doneAt ? [dayOf(task.doneAt)] : [])),
  ];
  return days.length === 0 ? null : days.reduce((a, b) => (a > b ? a : b));
}

/**
 * What to do next, most pressing first: overdue tasks, an offer to answer,
 * an interview with no preparation written, today's tasks, then what the
 * application still lacks, and the rest of the tasks. `today` is the
 * dashboard zone's day.
 */
export function nextSteps(input: CaseInput, today: string): NextStep[] {
  const open = input.tasks
    .filter((task) => task.doneAt === null)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id)
    .map((task): NextStep => ({ kind: 'task', taskId: task.id, title: task.title, dueOn: task.dueOn, overdue: task.dueOn < today, today: task.dueOn === today }));
  const overdue = open.filter((s) => s.kind === 'task' && s.overdue);
  const dueToday = open.filter((s) => s.kind === 'task' && s.today);
  const later = open.filter((s) => s.kind === 'task' && !s.overdue && !s.today);
  if (isClosed(input.job)) return [...overdue, ...dueToday, ...later];

  const steps: NextStep[] = [...overdue];
  const applied = input.job.status === 'APPLIED' || input.job.appliedAt !== null;
  if (input.offer?.status === 'open') steps.push({ kind: 'decide-offer', decisionBy: input.offer.decisionBy });
  for (const round of input.rounds) {
    const ahead = round.scheduledAt === null || dayOf(round.scheduledAt) >= today;
    if (round.outcome === 'pending' && ahead && !round.hasPrep) steps.push({ kind: 'prepare-interview', roundId: round.id, name: round.name, at: round.scheduledAt });
  }
  steps.push(...dueToday);
  if (!applied) {
    if (input.pack?.status === 'ready' && input.pack.sentAt === null) steps.push({ kind: 'review-pack' });
    if (!input.matches.some((m) => !m.draft)) steps.push({ kind: 'compare' });
    const hasLetter = input.letters.length > 0 || input.documents.some((d) => d.kind === 'cover_letter');
    if (!hasLetter) steps.push({ kind: 'letter' });
  }
  const drafts = input.documents.filter((d) => d.status === 'draft').length;
  if (drafts > 0) steps.push({ kind: 'approve-documents', count: drafts });
  if (applied && open.length === 0 && input.offer === null) {
    const since = lastActivityDay(input);
    if (since !== null && dayStart(today).getTime() - dayStart(since).getTime() >= FOLLOW_UP_DAYS * DAY_MS) steps.push({ kind: 'follow-up', quietSince: since });
  }
  return [...steps, ...later];
}

/** The newest comparison that is not a draft: the score the case file quotes. */
export function latestMatch(matches: readonly CaseMatch[]): CaseMatch | null {
  return [...matches].filter((m) => !m.draft).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)[0] ?? null;
}

/** The suffix of a Markdown export's file name: the job's id and a slug of its title, ASCII only. */
export function caseFileName(jobId: number, title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
  return `case-file-${jobId}${slug ? `-${slug}` : ''}.md`;
}

/** A cell of a Markdown line: no line breaks, no table pipes, no heading or list marker at its head. */
export function mdText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\\`*_[\]|<>])/g, '\\$1')
    .replace(/^([#>+-])/, '\\$1');
}
