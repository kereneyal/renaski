import { nextStep, stateOf, type HubSource, type SourceState, type Tick } from '../source-hub/model';
import { isFailing, isFailureStatus, isSilent, type FetchStatus } from '../fetchers/source-health';
import { sourceFamily } from './source-groups';
import { employerKey, sourceIsEmployer } from '../employer';

/*
 * Company monitoring (ADR 1055): /companies as a control room — Observe,
 * Triage, Expand — rather than one long list. Pure: every word a row says
 * about itself is decided here from columns the pipeline already writes
 * (`Company`, the jobs it stored in the last seven days), so the page, its
 * filters and its sort read one answer. Four things stay four things: a
 * Target (its own page) is not a watched company, a watched company is not
 * every source, and a muted employer is neither.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** The window "new" means while there is no "since your last visit" (ADR 1055, stage 3). */
export const ACTIVITY_DAYS = 7;
/** A page drawn in the browser whose last paste is older than this asks for a fresh one. */
const PASTE_STALE_DAYS = 7;
/** A source added this recently and not read yet is waiting for its first tick, not stuck. */
export const NEVER_CHECKED_GRACE_MS = 2 * 60 * 60 * 1000;
/** How many rows each list on the Overview shows before "see all". */
export const OVERVIEW_ROWS = 8;

const MONITOR_VIEWS = ['overview', 'watched', 'sources', 'employers', 'muted'] as const;
export type MonitorView = (typeof MONITOR_VIEWS)[number];

export function parseView(raw: string | undefined): MonitorView {
  return (MONITOR_VIEWS as readonly string[]).includes(raw ?? '') ? (raw as MonitorView) : 'overview';
}

/** Whether the system reads it: on, switched off (by its row or its family), or never — the person pastes it. */
export type Monitoring = 'on' | 'paused' | 'manual';
/** What its answers say, apart from whether it is read. */
export type Health = 'healthy' | 'degraded' | 'broken' | 'notChecked';
/** What it brought in the last ACTIVITY_DAYS. */
export type Activity = 'newJobs' | 'pageChanged' | 'none';
/** Why a row needs a look, most urgent first. */
const ATTENTION_KINDS = ['failing', 'paste', 'silent', 'erroring', 'never'] as const;
export type Attention = (typeof ATTENTION_KINDS)[number];
/** The one thing the row suggests. Every one is a page here or a POST the person presses; none reaches outside by itself. */
export type RowAction = 'paste' | 'reprobe' | 'files' | 'mapping' | 'keys' | 'review' | 'enable' | 'family' | 'viewJobs' | 'none';
/** The Sources tab's kinds, in the reader's terms rather than the enum's. */
export const SOURCE_KINDS = ['board', 'aggregator', 'feed', 'folder'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface MonitorSource {
  id: number;
  name: string;
  atsType: string;
  atsToken: string;
  active: boolean;
  watched: boolean;
  careerUrl: string | null;
  /** Its family is switched off on Settings → Sources. */
  familyPaused: boolean;
  createdAt: Date;
  lastFetchedAt: Date | null;
  lastOkAt: Date | null;
  lastFetchStatus: string | null;
  consecutiveFailures: number;
  checkEvery: string;
  alertPolicy: string;
  nextCheckAt: Date | null;
  /** A change watch saw the page move and has not said so yet. */
  changePending: boolean;
  /** When the current pending change was observed; NULL for legacy rows. */
  pendingContentChangedAt: Date | null;
  lastContentAlertAt: Date | null;
  pastedAt: Date | null;
  /** Postings stored from it in the last ACTIVITY_DAYS. */
  newJobs: number;
  /** Postings stored from it since the Overview's window opened (`sinceWindow`). */
  newSinceVisit: number;
  /** Postings stored from it in the ACTIVITY_DAYS before the last ACTIVITY_DAYS: the trend's other half. */
  jobsWeekBefore: number;
  jobsTotal: number;
}

export interface MonitorRow extends MonitorSource {
  monitoring: Monitoring;
  health: Health;
  activity: Activity;
  attention: Attention | null;
  action: RowAction;
  kind: SourceKind;
}

/** A page the person pastes from the browser: watched, never fetched. */
function isManual(atsType: string): boolean {
  return atsType === 'BROWSER_PAGE';
}

export function kindOf(atsType: string): SourceKind {
  if (atsType === 'FOLDER') return 'folder';
  const family = sourceFamily(atsType);
  if (family === 'vendor') return 'board';
  if (family === 'aggregator') return 'aggregator';
  return 'feed';
}

function hubSource(s: MonitorSource): HubSource {
  return {
    id: s.id,
    name: s.name,
    atsType: s.atsType,
    active: s.active,
    createdAt: s.createdAt,
    lastFetchStatus: s.lastFetchStatus,
    consecutiveFailures: s.consecutiveFailures,
    lastOkAt: s.lastOkAt,
    lastFetchedAt: s.lastFetchedAt,
    familyPaused: s.familyPaused,
  };
}

function monitoringOf(s: MonitorSource): Monitoring {
  if (isManual(s.atsType)) return 'manual';
  return s.active && !s.familyPaused ? 'on' : 'paused';
}

/**
 * Health reads the answers, so a row switched off keeps saying how it last
 * answered. Silence is judged only on a row that is read: one switched off
 * is silent by instruction (ADR 0019).
 */
function healthOf(s: MonitorSource, now: Date): Health {
  if (isManual(s.atsType) || s.lastFetchStatus === null) return 'notChecked';
  if (isFailing(s)) return 'broken';
  const read = s.active && !s.familyPaused;
  if (isFailureStatus(s.lastFetchStatus as FetchStatus) || (read && isSilent(s, now))) return 'degraded';
  return 'healthy';
}

function activityOf(s: MonitorSource, now: Date): Activity {
  if (s.changePending) return 'pageChanged';
  if (s.lastContentAlertAt !== null && now.getTime() - s.lastContentAlertAt.getTime() < ACTIVITY_DAYS * DAY_MS) return 'pageChanged';
  return s.newJobs > 0 ? 'newJobs' : 'none';
}

function pasteDue(s: MonitorSource, now: Date): boolean {
  return s.pastedAt === null || now.getTime() - s.pastedAt.getTime() >= PASTE_STALE_DAYS * DAY_MS;
}

/** What the source hub says about it (ADR 1035), narrowed to what is worth a look today. */
function attentionOf(s: MonitorSource, now: Date, fetchingPaused: boolean): Attention | null {
  if (isManual(s.atsType)) return s.watched && pasteDue(s, now) ? 'paste' : null;
  const state: SourceState = stateOf(hubSource(s), now);
  switch (state) {
    case 'failing':
    case 'silent':
      return state;
    case 'erroring':
      // One answer from a busy vendor passes by itself; the hub says "later" and so do we.
      return nextStep(hubSource(s), state) === 'later' ? null : 'erroring';
    case 'never':
      // While fetching is paused nothing is read; the page says so once, above the list.
      return !fetchingPaused && now.getTime() - s.createdAt.getTime() >= NEVER_CHECKED_GRACE_MS ? 'never' : null;
    default:
      return null;
  }
}

function actionOf(s: MonitorSource, attention: Attention | null, now: Date): RowAction {
  if (isManual(s.atsType)) return 'paste';
  const hub = hubSource(s);
  const state = stateOf(hub, now);
  if (state === 'disabled') return 'enable';
  if (state === 'paused') return 'family';
  if (attention !== null) {
    const step = nextStep(hub, state);
    if (step === 'folder-files') return 'files';
    if (step === 'folder-mapping') return 'mapping';
    if (step === 'keys') return 'keys';
    if (attention === 'never') return 'review';
    // The source hub's repair (ADR 1035): another read would fail the same way and lengthen the streak.
    return 'reprobe';
  }
  return s.newJobs > 0 ? 'viewJobs' : 'none';
}

/** The first moment the activity window counts from. */
export function activitySince(now: Date): Date {
  return new Date(now.getTime() - ACTIVITY_DAYS * DAY_MS);
}

export function monitorRow(s: MonitorSource, now: Date, { fetchingPaused = false }: { fetchingPaused?: boolean } = {}): MonitorRow {
  const attention = attentionOf(s, now, fetchingPaused);
  return {
    ...s,
    monitoring: monitoringOf(s),
    health: healthOf(s, now),
    activity: activityOf(s, now),
    attention,
    action: actionOf(s, attention, now),
    kind: kindOf(s.atsType),
  };
}

const rankOf = (a: Attention | null): number => (a === null ? ATTENTION_KINDS.length : ATTENTION_KINDS.indexOf(a));

const byName = (a: MonitorRow, b: MonitorRow): number => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id;

/** What needs a look first, then what brought something, then by name. */
function issuesFirst(a: MonitorRow, b: MonitorRow): number {
  return rankOf(a.attention) - rankOf(b.attention) || b.newJobs - a.newJobs || byName(a, b);
}

function byActivity(a: MonitorRow, b: MonitorRow): number {
  const changed = (r: MonitorRow) => (r.activity === 'none' ? 0 : 1);
  return b.newJobs - a.newJobs || changed(b) - changed(a) || byName(a, b);
}

/** Soonest first; a row with no time set is due on the next tick, so it leads. */
function byNextCheck(a: MonitorRow, b: MonitorRow): number {
  const at = (r: MonitorRow) => (r.monitoring !== 'on' ? Number.POSITIVE_INFINITY : r.nextCheckAt === null ? 0 : r.nextCheckAt.getTime());
  return at(a) - at(b) || byName(a, b);
}

/** Most recently read first; never read last. */
function byLastChecked(a: MonitorRow, b: MonitorRow): number {
  const at = (r: MonitorRow) => r.lastFetchedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  return at(b) - at(a) || byName(a, b);
}

// --- the Overview ------------------------------------------------------------

export interface OverviewNumbers {
  newJobs: number;
  /** Watched companies that brought a posting or a page change. */
  watchedWithActivity: number;
  attention: number;
  healthy: number;
  /** Sources being read now — the denominator of `healthy`. */
  monitored: number;
}

export function overviewNumbers(rows: readonly MonitorRow[]): OverviewNumbers {
  const read = rows.filter((r) => r.monitoring === 'on');
  return {
    newJobs: rows.reduce((n, r) => n + r.newJobs, 0),
    watchedWithActivity: rows.filter((r) => r.watched && r.activity !== 'none').length,
    attention: rows.filter((r) => r.attention !== null).length,
    healthy: read.filter((r) => r.health === 'healthy').length,
    monitored: read.length,
  };
}

export function needsAttention(rows: readonly MonitorRow[]): MonitorRow[] {
  return rows.filter((r) => r.attention !== null).sort(issuesFirst);
}

export function recentActivity(rows: readonly MonitorRow[]): MonitorRow[] {
  return rows.filter((r) => r.activity !== 'none').sort(byActivity);
}

// --- the lists: search, filter, sort -----------------------------------------

export const WATCHED_FILTERS = ['new', 'attention', 'on', 'paused', 'manual'] as const;
export type WatchedFilter = (typeof WATCHED_FILTERS)[number];
export const WATCHED_SORTS = ['issues', 'activity', 'name', 'next'] as const;
export type WatchedSort = (typeof WATCHED_SORTS)[number];

export const SOURCE_HEALTHS = ['healthy', 'degraded', 'broken', 'notChecked'] as const;
export const SOURCE_STATES = ['on', 'paused'] as const;
export type SourceStateFilter = (typeof SOURCE_STATES)[number];
export const SOURCE_SORTS = ['issues', 'activity', 'name', 'checked'] as const;
export type SourceSort = (typeof SOURCE_SORTS)[number];

export interface WatchedQuery {
  q: string;
  filter: WatchedFilter | null;
  sort: WatchedSort;
}

export interface SourcesQuery {
  q: string;
  health: Health | null;
  kind: SourceKind | null;
  state: SourceStateFilter | null;
  sort: SourceSort;
}

/** A search box's text, trimmed and bounded: it only ever narrows a list on this page. */
const MAX_QUERY = 100;
const readQ = (raw: string | undefined): string => (raw ?? '').trim().slice(0, MAX_QUERY);

function pick<T extends string>(list: readonly T[], raw: string | undefined): T | null {
  return (list as readonly string[]).includes(raw ?? '') ? (raw as T) : null;
}

export function parseWatchedQuery(get: (key: string) => string | undefined): WatchedQuery {
  return { q: readQ(get('q')), filter: pick(WATCHED_FILTERS, get('filter')), sort: pick(WATCHED_SORTS, get('sort')) ?? 'issues' };
}

export function parseSourcesQuery(get: (key: string) => string | undefined): SourcesQuery {
  return {
    q: readQ(get('q')),
    health: pick(SOURCE_HEALTHS, get('health')),
    kind: pick(SOURCE_KINDS, get('kind')),
    state: pick(SOURCE_STATES, get('state')),
    sort: pick(SOURCE_SORTS, get('sort')) ?? 'issues',
  };
}

/** Name or address, any case: the token is how a person tells two boards of one company apart. */
function matchesQ(r: MonitorRow, q: string): boolean {
  if (q === '') return true;
  const needle = q.toLocaleLowerCase();
  return r.name.toLocaleLowerCase().includes(needle) || r.atsToken.toLocaleLowerCase().includes(needle);
}

function watchedFilter(r: MonitorRow, f: WatchedFilter | null): boolean {
  switch (f) {
    case null:
      return true;
    case 'new':
      return r.activity !== 'none';
    case 'attention':
      return r.attention !== null;
    default:
      return r.monitoring === f;
  }
}

const WATCHED_ORDER: Record<WatchedSort, (a: MonitorRow, b: MonitorRow) => number> = {
  issues: issuesFirst,
  activity: byActivity,
  name: byName,
  next: byNextCheck,
};

/** The watched companies: the rows the person chose by hand, a page they paste included. */
export function watchedRows(rows: readonly MonitorRow[], query: WatchedQuery): MonitorRow[] {
  return rows.filter((r) => r.watched && matchesQ(r, query.q) && watchedFilter(r, query.filter)).sort(WATCHED_ORDER[query.sort]);
}

const SOURCE_ORDER: Record<SourceSort, (a: MonitorRow, b: MonitorRow) => number> = {
  issues: issuesFirst,
  activity: byActivity,
  name: byName,
  checked: byLastChecked,
};

/** Every row the tick reads; a page the person pastes is no source. */
export function isSource(r: MonitorSource): boolean {
  return !isManual(r.atsType);
}

export function sourceRows(rows: readonly MonitorRow[], query: SourcesQuery): MonitorRow[] {
  return rows
    .filter(
      (r) =>
        isSource(r) &&
        matchesQ(r, query.q) &&
        (query.health === null || r.health === query.health) &&
        (query.kind === null || r.kind === query.kind) &&
        (query.state === null || r.monitoring === query.state),
    )
    .sort(SOURCE_ORDER[query.sort]);
}

/** How many filters stand on a query, for the button that opens them on a phone. */
export function activeFilterCount(query: WatchedQuery | SourcesQuery): number {
  if ('filter' in query) return (query.filter === null ? 0 : 1) + (query.q === '' ? 0 : 1);
  return [query.health, query.kind, query.state].filter((v) => v !== null).length + (query.q === '' ? 0 : 1);
}

// --- addresses ----------------------------------------------------------------

/** The page's address for a view and its query; the defaults stay out of the URL. */
export function monitorHref(view: MonitorView, params: Record<string, string | null | undefined> = {}, anchor?: string): string {
  const search = new URLSearchParams();
  if (view !== 'overview') search.set('view', view);
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') continue;
    if (k === 'sort' && v === 'issues') continue;
    search.set(k, v);
  }
  const qs = search.toString();
  return `/companies${qs === '' ? '' : `?${qs}`}${anchor ? `#${anchor}` : ''}`;
}

export function watchedHref(query: WatchedQuery, patch: Partial<WatchedQuery> = {}): string {
  const next = { ...query, ...patch };
  return monitorHref('watched', { q: next.q, filter: next.filter, sort: next.sort });
}

export function sourcesHref(query: SourcesQuery, patch: Partial<SourcesQuery> = {}): string {
  const next = { ...query, ...patch };
  return monitorHref('sources', { q: next.q, health: next.health, kind: next.kind, state: next.state, sort: next.sort });
}

/** Where the add flow and the one-company form send a refusal back to. */
export const ADD_HREF = '/companies/add';

// --- many rows at once (ADR 1055, stage 2) -----------------------------------

/**
 * What a ticked set of rows may be told at once. Never a delete: removing a
 * source takes its jobs with it, so it stays one row at a time, behind its
 * impact screen.
 */
export const BULK_ACTIONS = ['on', 'off', 'interval', 'policy', 'unwatch'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];
/** One press changes at most this many rows; a page never lists more than it has. */
export const BULK_MAX = 500;

export interface BulkCandidate {
  id: number;
  atsType: string;
  active: boolean;
  watched: boolean;
  familyPaused: boolean;
  checkEvery: string;
  alertPolicy: string;
}

export interface BulkPlan {
  /** The rows the press changes. */
  change: number[];
  /** Already as asked: nothing to write. */
  unchanged: number;
  /** Rows this action cannot apply to (a pasted page switched on, a family that is off, a row not watched). */
  refused: number;
}

/** Whether `action` changes the row, finds it already so, or cannot apply to it. */
function bulkVerdict(r: BulkCandidate, action: BulkAction, value: string | null): 'change' | 'same' | 'refused' {
  // A page the person pastes is never read by the tick (TASKS N8), and a row not fetched is no source to switch.
  const fetched = r.atsType !== 'BROWSER_PAGE' && r.atsType !== 'IMPORT' && r.atsType !== 'MANUAL';
  switch (action) {
    case 'on':
      // A family switched off on Settings → Sources wins over the row: switching the row on would read nothing.
      if (!fetched || r.familyPaused) return 'refused';
      return r.active ? 'same' : 'change';
    case 'off':
      if (!fetched) return 'refused';
      return r.active ? 'change' : 'same';
    case 'interval':
      if (!r.watched || !fetched) return 'refused';
      return r.checkEvery === value ? 'same' : 'change';
    case 'policy':
      // A change watch has no postings to alert about one by one.
      if (!r.watched || !fetched || r.atsType === 'CAREER_PAGE') return 'refused';
      return r.alertPolicy === value ? 'same' : 'change';
    case 'unwatch':
      return r.watched ? 'change' : 'same';
  }
}

/** The ticked rows sorted into what changes, what already is so and what this action cannot touch. */
export function planBulk(rows: readonly BulkCandidate[], action: BulkAction, value: string | null = null): BulkPlan {
  const plan: BulkPlan = { change: [], unchanged: 0, refused: 0 };
  for (const r of rows) {
    const v = bulkVerdict(r, action, value);
    if (v === 'change') plan.change.push(r.id);
    else if (v === 'same') plan.unchanged++;
    else plan.refused++;
  }
  return plan;
}

/** The ids a bulk form sent: whole positive numbers, each once, at most BULK_MAX. */
export function readBulkIds(raw: readonly string[]): number[] {
  const out = new Set<number>();
  for (const v of raw) {
    if (!/^\d{1,9}$/.test(v)) continue;
    const n = Number(v);
    if (n > 0) out.add(n);
    if (out.size >= BULK_MAX) break;
  }
  return [...out];
}

// --- the details drawer -------------------------------------------------------

/** How many of a row's latest answers its drawer lists; the source's own page has the rest. */
export const HISTORY_TICKS = 10;

export interface ShortHistory {
  ticks: Tick[];
  /** Answers in the window the hub counts (source-hub TICK_DAYS), and how many of them failed. */
  read: number;
  failed: number;
}

export function shortHistory(ticks: readonly Tick[], isFailure: (status: string) => boolean): ShortHistory {
  return { ticks: ticks.slice(0, HISTORY_TICKS), read: ticks.length, failed: ticks.filter((t) => isFailure(t.status)).length };
}

/**
 * The company behind a row, for the drawer's links to Targets and Research
 * (ADR 1037, 1014): only where the source IS the employer — a board, its
 * careers page. An aggregator, a feed or a folder can carry many employers,
 * and naming the source as one would file research under the wrong company.
 */
export function companyKeyOf(r: Pick<MonitorSource, 'name' | 'atsType'>): string | null {
  // A feed the person adds may carry many employers (ADR 0036), so it names none here.
  if (!sourceIsEmployer(r.atsType) || r.atsType === 'MANUAL' || r.atsType === 'FEED') return null;
  return employerKey(r.name);
}

export interface CompanyLinks {
  /** The target that holds this company, or null: the link then starts one with the name filled in. */
  targetId: number | null;
  research: { current: number; expired: number };
  targetHref: string;
  researchHref: string;
}

export function companyLinks(
  r: Pick<MonitorSource, 'name' | 'atsType'>,
  targets: ReadonlyMap<string, number>,
  research: ReadonlyMap<string, { current: number; expired: number }>,
): CompanyLinks | null {
  const key = companyKeyOf(r);
  if (key === null) return null;
  const targetId = targets.get(key) ?? null;
  const counts = research.get(key) ?? { current: 0, expired: 0 };
  const name = encodeURIComponent(r.name);
  return {
    targetId,
    research: counts,
    targetHref: targetId === null ? `/targets/new?company=${name}` : `/targets/${targetId}`,
    researchHref: counts.current + counts.expired > 0 ? `/research?company=${encodeURIComponent(key)}` : `/research/new?company=${name}`,
  };
}

/** Fewer answers than this say nothing about how reliable a source is. */
export const RELIABILITY_MIN_READS = 5;

/** The share of a row's answers in the hub's window that were not a failure, in whole percent; null on too few. */
export function reliabilityOf(h: Pick<ShortHistory, 'read' | 'failed'>): number | null {
  if (h.read < RELIABILITY_MIN_READS) return null;
  return Math.round((100 * (h.read - h.failed)) / h.read);
}

export type Trend = 'up' | 'down' | 'same' | 'none';

/** This week's postings against the week before: a direction, never a percentage of a handful. */
export function trendOf(r: Pick<MonitorSource, 'newJobs' | 'jobsWeekBefore'>): Trend {
  if (r.newJobs === 0 && r.jobsWeekBefore === 0) return 'none';
  if (r.newJobs > r.jobsWeekBefore) return 'up';
  if (r.newJobs < r.jobsWeekBefore) return 'down';
  return 'same';
}

/** What a row's drawer shows beyond the row itself. */
export interface RowDetails {
  history: ShortHistory;
  company: CompanyLinks | null;
}

// --- since your last visit (stage 3) -------------------------------------------

/**
 * How far back "since your last visit" reaches. A dismissed posting is
 * deleted after thirty days (cleanup-job.ts), so an older visit cannot be
 * counted honestly; the page says it counts the thirty days instead.
 */
export const SINCE_MAX_DAYS = 30;

export type SinceMode = 'visit' | 'clamped' | 'first';

export interface SinceWindow {
  /** The moment the counts start. */
  from: Date;
  mode: SinceMode;
  /** The visit the person marked, or null when they never did. */
  lastVisit: Date | null;
}

/** Where "new" starts: the last visit the person marked, at most SINCE_MAX_DAYS back; with none, the last week. */
export function sinceWindow(seenAt: Date | null, now: Date): SinceWindow {
  if (seenAt === null) return { from: activitySince(now), mode: 'first', lastVisit: null };
  const floor = now.getTime() - SINCE_MAX_DAYS * DAY_MS;
  if (seenAt.getTime() < floor) return { from: new Date(floor), mode: 'clamped', lastVisit: seenAt };
  // A stamp ahead of the clock (a clock moved back) counts from now: nothing is new yet.
  return { from: seenAt.getTime() > now.getTime() ? now : seenAt, mode: 'visit', lastVisit: seenAt };
}

export interface SinceVisit {
  window: SinceWindow;
  newJobs: number;
  /** Rows that stored a posting since, most first. */
  withJobs: MonitorRow[];
  /** Change watches whose page moved since. */
  pageChanges: MonitorRow[];
  /** Sources added since. */
  added: MonitorRow[];
  /** Rows that need a look now and answered well, or were added, after the window opened: trouble that is new. */
  newProblems: MonitorRow[];
}

const at = (d: Date | null): number => (d === null ? -Infinity : d.getTime());

export function sinceVisit(rows: readonly MonitorRow[], window: SinceWindow): SinceVisit {
  const from = window.from.getTime();
  return {
    window,
    newJobs: rows.reduce((n, r) => n + r.newSinceVisit, 0),
    withJobs: rows.filter((r) => r.newSinceVisit > 0).sort((a, b) => b.newSinceVisit - a.newSinceVisit || byName(a, b)),
    pageChanges: rows
      .filter((r) => at(r.pendingContentChangedAt) >= from || at(r.lastContentAlertAt) >= from)
      .sort(byName),
    added: rows.filter((r) => r.createdAt.getTime() >= from).sort(byName),
    newProblems: rows
      .filter((r) => r.attention !== null && r.attention !== 'paste' && (at(r.lastOkAt) >= from || r.createdAt.getTime() >= from))
      .sort(issuesFirst),
  };
}
