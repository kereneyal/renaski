// ADR 1025: the insights hub (post-MVP) — one ranked action queue for today,
// the stored postings broken down by source, company and status, and the
// funnel from found to offer. Pure functions over rows the route reads: every
// number is a count of stored rows, nothing is asked of a model, nothing is
// sent, and nothing is written.

import type { TaskItem } from './today';
import type { StageTimeLine } from './stage-time';

/** The windows the page offers, in days, measured back from now by when a posting was found. */
export const INSIGHT_WINDOWS = [30, 90, 365] as const;
export type InsightWindow = (typeof INSIGHT_WINDOWS)[number];
const DEFAULT_WINDOW: InsightWindow = 30;

/** The queue lists this many actions; the rest are counted. */
export const QUEUE_LIMIT = 12;
/** Strong matches the queue offers for review at most, so tasks are never pushed off it. */
export const REVIEW_LIMIT = 5;
/** A match older than this is not "new" any more: the queue leaves it to /jobs. */
const REVIEW_MAX_AGE_DAYS = 14;
/** Rows each breakdown lists; the rest are counted. */
export const BREAKDOWN_LIMIT = 10;
/** A rate is shown only when its denominator holds at least this many rows. */
const RATE_FLOOR = 3;
/** The threshold when no search is running: the profile default. */
export const DEFAULT_MATCH_FLOOR = 70;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The window a request names; anything unknown is the default. */
export function readInsightWindow(value: string | undefined): InsightWindow {
  const n = Number(value);
  return (INSIGHT_WINDOWS as readonly number[]).includes(n) ? (n as InsightWindow) : DEFAULT_WINDOW;
}

export function insightWindowStart(now: Date, days: InsightWindow): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** The lowest floor of the running searches: a posting that clears any of them is a match. */
export function matchFloor(floors: readonly number[]): number {
  return floors.length > 0 ? Math.min(...floors) : DEFAULT_MATCH_FLOOR;
}

export interface InsightJob {
  id: number;
  title: string;
  /** The hiring company as the page names it. */
  company: string;
  /** What groups two spellings of one company (employerKey), else the name. */
  companyKey: string;
  /** The source's kind (Company.atsType). */
  source: string;
  status: string;
  pipelineStage: string | null;
  fitScore: number | null;
  fetchedAt: Date;
  appliedAt: Date | null;
  /** Every stage the job has stood in: the ledger's moves and the current one. */
  stagesReached: readonly string[];
  hasOffer: boolean;
  /** The liveness ladder's verdict; `expired` means the posting is closed. */
  liveness: string | null;
}

/** A posting deleted after it was dismissed: only its source and when it was found are kept (#474). */
export interface ForgottenPosting {
  source: string;
  seenAt: Date;
}

/** How far a posting went, each step implying the ones before it. */
export interface Reach {
  scored: boolean;
  matched: boolean;
  applied: boolean;
  conversation: boolean;
  offer: boolean;
}

/**
 * The steps a job reached. Applying counts as a match even under the floor
 * (the person chose it), a conversation is any work stage after Applied the
 * job ever stood in, and an offer is a recorded offer or the Offer column.
 * A job that later left through Rejected keeps what it reached before.
 */
export function reachOf(job: InsightJob, floor: number, workStages: readonly string[]): Reach {
  const offer = job.hasOffer || job.stagesReached.includes('offer');
  const conversation = offer || job.stagesReached.some((s) => workStages.includes(s));
  const applied = conversation || job.status === 'APPLIED' || job.appliedAt !== null || job.stagesReached.includes('applied');
  const matched = applied || (job.fitScore !== null && job.fitScore >= floor);
  const scored = matched || job.fitScore !== null;
  return { scored, matched, applied, conversation, offer };
}

const FUNNEL_STEPS = ['found', 'scored', 'matched', 'applied', 'conversation', 'offer'] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export interface FunnelRow {
  step: FunnelStep;
  count: number;
  /** Share of the step before, in whole percent; null for the first step or a denominator under RATE_FLOOR. */
  fromPrevious: number | null;
}

/** A percentage of `part` in `whole`, or null when the whole is too small to say anything. */
export function rate(part: number, whole: number): number | null {
  return whole >= RATE_FLOOR ? Math.round((part / whole) * 100) : null;
}

export function funnel(jobs: readonly InsightJob[], forgotten: number, floor: number, workStages: readonly string[]): FunnelRow[] {
  const counts: Record<FunnelStep, number> = { found: jobs.length + forgotten, scored: 0, matched: 0, applied: 0, conversation: 0, offer: 0 };
  for (const job of jobs) {
    const r = reachOf(job, floor, workStages);
    if (r.scored) counts.scored++;
    if (r.matched) counts.matched++;
    if (r.applied) counts.applied++;
    if (r.conversation) counts.conversation++;
    if (r.offer) counts.offer++;
  }
  return FUNNEL_STEPS.map((step, i) => ({
    step,
    count: counts[step],
    fromPrevious: i === 0 ? null : rate(counts[step], counts[FUNNEL_STEPS[i - 1]!]),
  }));
}

export interface BreakdownRow {
  key: string;
  label: string;
  found: number;
  matched: number;
  applied: number;
  conversation: number;
  /** Mean fit of the scored rows, rounded; null when none was scored. */
  avgFit: number | null;
  /** Matches among scored rows, percent. */
  matchRate: number | null;
  /** Conversations among applications, percent. */
  responseRate: number | null;
}

export interface Breakdown {
  rows: BreakdownRow[];
  /** Groups past BREAKDOWN_LIMIT, not listed. */
  more: number;
}

interface Tally {
  label: string;
  found: number;
  scored: number;
  fitSum: number;
  matched: number;
  applied: number;
  conversation: number;
}

/**
 * Jobs grouped by `keyOf`, the groups that led somewhere first: most
 * conversations, then applications, then matches, then postings found.
 */
export function breakdown(
  jobs: readonly InsightJob[],
  keyOf: (job: InsightJob) => { key: string; label: string },
  floor: number,
  workStages: readonly string[],
  extraFound: readonly { key: string; label: string }[] = [],
): Breakdown {
  const tallies = new Map<string, Tally>();
  const tallyFor = (key: string, label: string): Tally => {
    let t = tallies.get(key);
    if (!t) {
      t = { label, found: 0, scored: 0, fitSum: 0, matched: 0, applied: 0, conversation: 0 };
      tallies.set(key, t);
    }
    return t;
  };
  for (const job of jobs) {
    const { key, label } = keyOf(job);
    const t = tallyFor(key, label);
    const r = reachOf(job, floor, workStages);
    t.found++;
    if (job.fitScore !== null) {
      t.scored++;
      t.fitSum += job.fitScore;
    }
    if (r.matched) t.matched++;
    if (r.applied) t.applied++;
    if (r.conversation) t.conversation++;
  }
  for (const { key, label } of extraFound) tallyFor(key, label).found++;

  const all = [...tallies.entries()]
    .map(([key, t]) => ({
      key,
      label: t.label,
      found: t.found,
      matched: t.matched,
      applied: t.applied,
      conversation: t.conversation,
      avgFit: t.scored > 0 ? Math.round(t.fitSum / t.scored) : null,
      matchRate: rate(t.matched, t.scored),
      responseRate: rate(t.conversation, t.applied),
    }))
    .sort(
      (a, b) =>
        b.conversation - a.conversation ||
        b.applied - a.applied ||
        b.matched - a.matched ||
        b.found - a.found ||
        a.label.localeCompare(b.label),
    );
  return { rows: all.slice(0, BREAKDOWN_LIMIT), more: Math.max(0, all.length - BREAKDOWN_LIMIT) };
}

export interface StatusRow {
  status: string;
  count: number;
  /** Share of every posting in the window, percent (no floor: the shares add up). */
  share: number;
}

/** How many postings stand in each status now, in the order given. */
export function statusCounts(jobs: readonly InsightJob[], order: readonly string[]): StatusRow[] {
  const counts = new Map<string, number>();
  for (const job of jobs) counts.set(job.status, (counts.get(job.status) ?? 0) + 1);
  return order
    .map((status) => ({ status, count: counts.get(status) ?? 0 }))
    .filter((r) => r.count > 0)
    .map((r) => ({ ...r, share: jobs.length > 0 ? Math.round((r.count / jobs.length) * 100) : 0 }));
}

export interface StageRow {
  stage: string;
  count: number;
}

/** Board cards per current stage, in the board's column order; a stage no column names comes last. */
export function stageCounts(jobs: readonly InsightJob[], columns: readonly string[]): StageRow[] {
  const counts = new Map<string, number>();
  for (const job of jobs) if (job.pipelineStage) counts.set(job.pipelineStage, (counts.get(job.pipelineStage) ?? 0) + 1);
  const known = columns.filter((s) => counts.has(s)).map((stage) => ({ stage, count: counts.get(stage)! }));
  const rest = [...counts.keys()].filter((s) => !columns.includes(s)).sort().map((stage) => ({ stage, count: counts.get(stage)! }));
  return [...known, ...rest];
}

export type ActionKind = 'overdue' | 'due-today' | 'ready' | 'review' | 'stalled';

/** The order of the queue: what is late, what is due, what only needs a press, what is new, what went quiet. */
const ACTION_ORDER: readonly ActionKind[] = ['overdue', 'due-today', 'ready', 'review', 'stalled'];

export interface ActionItem {
  kind: ActionKind;
  /** The job the action is about, when it is about one. */
  jobId: number | null;
  /** The task, for the two task kinds. */
  taskId: number | null;
  title: string;
  company: string | null;
  /** YYYY-MM-DD for a task; null otherwise. */
  dueOn: string | null;
  fitScore: number | null;
  /** How long a card has stood in its stage, as the board words it. */
  line: StageTimeLine | null;
}

export interface QueueCard {
  id: number;
  title: string;
  company: string;
  stage: string;
  line: StageTimeLine | null;
}

export interface QueueInput {
  today: string;
  now: Date;
  floor: number;
  tasks: readonly TaskItem[];
  cards: readonly QueueCard[];
  /** New and alerted postings: the queue picks the strong recent open ones. */
  candidates: readonly InsightJob[];
}

export interface ActionQueue {
  items: ActionItem[];
  /** Actions past QUEUE_LIMIT, not listed. */
  more: number;
}

/**
 * Today's actions as one ranked list. A late task comes first, then today's,
 * a card on Ready to apply, a strong match found in the last two weeks that
 * nobody has looked at (best fit first, closed postings left out), and a
 * card that went quiet. A job is listed once, under its first reason.
 */
export function actionQueue(input: QueueInput): ActionQueue {
  const items: ActionItem[] = [];
  const seenJobs = new Set<number>();
  const pushJob = (item: ActionItem): void => {
    if (item.jobId !== null) {
      if (seenJobs.has(item.jobId)) return;
      seenJobs.add(item.jobId);
    }
    items.push(item);
  };
  const taskItem = (kind: ActionKind, task: TaskItem): ActionItem => ({
    kind,
    jobId: task.jobId,
    taskId: task.id,
    title: task.title,
    company: null,
    dueOn: task.dueOn,
    fitScore: null,
    line: null,
  });
  const cardItem = (kind: ActionKind, card: QueueCard): ActionItem => ({
    kind,
    jobId: card.id,
    taskId: null,
    title: card.title,
    company: card.company,
    dueOn: null,
    fitScore: null,
    line: card.line,
  });

  const byDue = [...input.tasks].sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id);
  // A task names its job, but two tasks on one job are two actions: tasks are not deduplicated.
  for (const task of byDue.filter((t) => t.dueOn < input.today)) items.push(taskItem('overdue', task));
  for (const task of byDue.filter((t) => t.dueOn === input.today)) items.push(taskItem('due-today', task));
  for (const task of items) if (task.jobId !== null) seenJobs.add(task.jobId);

  for (const card of input.cards.filter((c) => c.stage === 'ready')) pushJob(cardItem('ready', card));

  const since = input.now.getTime() - REVIEW_MAX_AGE_DAYS * DAY_MS;
  const fresh = input.candidates
    .filter(
      (j) =>
        (j.status === 'NEW' || j.status === 'ALERTED') &&
        j.pipelineStage === null &&
        j.fitScore !== null &&
        j.fitScore >= input.floor &&
        j.liveness !== 'expired' &&
        j.fetchedAt.getTime() >= since,
    )
    .sort((a, b) => b.fitScore! - a.fitScore! || b.fetchedAt.getTime() - a.fetchedAt.getTime() || a.id - b.id)
    .slice(0, REVIEW_LIMIT);
  for (const j of fresh)
    pushJob({ kind: 'review', jobId: j.id, taskId: null, title: j.title, company: j.company, dueOn: null, fitScore: j.fitScore, line: null });

  const stalled = input.cards
    .filter((c) => c.stage !== 'ready' && c.line?.stale === true)
    .sort((a, b) => (a.line?.since.getTime() ?? 0) - (b.line?.since.getTime() ?? 0) || a.id - b.id);
  for (const card of stalled) pushJob(cardItem('stalled', card));

  // Already in ACTION_ORDER by construction; the sort keeps it so if a step above moves.
  const ordered = items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => ACTION_ORDER.indexOf(a.item.kind) - ACTION_ORDER.indexOf(b.item.kind) || a.i - b.i)
    .map(({ item }) => item);
  return { items: ordered.slice(0, QUEUE_LIMIT), more: Math.max(0, ordered.length - QUEUE_LIMIT) };
}
