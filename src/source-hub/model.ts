import { isFailureStatus, quietReason, type FetchStatus } from '../fetchers/source-health';

/*
 * The source health hub (ADR 1035), pure: what each source was asked, when,
 * what it answered and what became of its postings, read off rows the
 * pipeline already writes (the fetch runs' `bySource`, the source's own
 * health columns, the jobs). It decides nothing and changes nothing: every
 * next step it names is a page the person opens.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** The window of the hub's tick counts; the detail page reads the whole run history. */
export const TICK_DAYS = 7;
/** How many of one source's answers its own page lists. */
export const DETAIL_TICKS = 50;

/** The runs whose `bySource` says what each source answered. */
export const WALK_RUNS = ['fetch', 'fetch-now', 'folder-watch'] as const;

export interface HubSource {
  id: number;
  name: string;
  atsType: string;
  active: boolean;
  createdAt: Date;
  lastFetchStatus: string | null;
  consecutiveFailures: number;
  lastOkAt: Date | null;
  lastFetchedAt: Date | null;
  /** The source's family is switched off on Settings → Sources. */
  familyPaused: boolean;
}

export interface RunRow {
  id: number;
  startedAt: Date;
  stats: unknown;
}

/** One answer of one source in one run. */
export interface Tick {
  runId: number;
  at: Date;
  status: string;
  count: number;
  ms: number;
}

interface StatEntry {
  name: string;
  id?: number;
  kind?: string;
  status: string;
  count: number;
  ms: number;
}

function entriesOf(stats: unknown): StatEntry[] {
  if (stats === null || typeof stats !== 'object') return [];
  const list = (stats as { bySource?: unknown }).bySource;
  if (!Array.isArray(list)) return [];
  return list.flatMap((e): StatEntry[] => {
    if (e === null || typeof e !== 'object') return [];
    const r = e as Record<string, unknown>;
    if (typeof r.name !== 'string' || typeof r.status !== 'string') return [];
    return [
      {
        name: r.name,
        id: typeof r.id === 'number' ? r.id : undefined,
        kind: typeof r.kind === 'string' ? r.kind : undefined,
        status: r.status,
        count: typeof r.count === 'number' ? r.count : 0,
        ms: typeof r.ms === 'number' ? r.ms : 0,
      },
    ];
  });
}

/**
 * Every run's answers, filed under the source that gave them, newest first.
 * A row since ADR 1035 names its source by id; an older one by name (and
 * kind, where it has one), and only a name exactly one source carries is
 * believed — a guess between two sources would put one's failure on the other.
 */
export function ticksBySource(runs: readonly RunRow[], sources: readonly HubSource[]): Map<number, Tick[]> {
  const known = new Set(sources.map((s) => s.id));
  const byName = new Map<string, number[]>();
  for (const s of sources) byName.set(s.name, [...(byName.get(s.name) ?? []), s.id]);
  const kindOf = new Map(sources.map((s) => [s.id, s.atsType]));
  const out = new Map<number, Tick[]>();
  for (const run of runs) {
    for (const e of entriesOf(run.stats)) {
      let id: number | undefined;
      if (e.id !== undefined) id = known.has(e.id) ? e.id : undefined;
      else {
        const named = (byName.get(e.name) ?? []).filter((c) => e.kind === undefined || kindOf.get(c) === e.kind);
        id = named.length === 1 ? named[0] : undefined;
      }
      if (id === undefined) continue;
      out.set(id, [...(out.get(id) ?? []), { runId: run.id, at: run.startedAt, status: e.status, count: e.count, ms: e.ms }]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => b.at.getTime() - a.at.getTime() || b.runId - a.runId);
  return out;
}

/** Where a source stands, most urgent first. */
const SOURCE_STATES = ['failing', 'silent', 'erroring', 'never', 'paused', 'disabled', 'imported', 'healthy'] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

/** The ones a person has something to look at. */
const ATTENTION: ReadonlySet<SourceState> = new Set(['failing', 'silent', 'erroring']);

/** Rows the person brings in by hand: never fetched, so nothing about them can fail. */
function brought(atsType: string): boolean {
  return atsType === 'IMPORT';
}

/** Sources that read with a key of the person's own (ADR 0034). */
function keyed(atsType: string): boolean {
  return atsType === 'ADZUNA' || atsType === 'FRANCETRAVAIL';
}

export function stateOf(s: HubSource, now: Date): SourceState {
  if (brought(s.atsType)) return 'imported';
  if (!s.active) return 'disabled';
  if (s.familyPaused) return 'paused';
  if (s.lastFetchStatus === null) return 'never';
  const quiet = quietReason(s, now);
  if (quiet) return quiet;
  if (isFailureStatus(s.lastFetchStatus as FetchStatus)) return 'erroring';
  return 'healthy';
}

/** The one page that can do something about a state, or nothing to do. */
export type NextStep = 'none' | 'enable' | 'family' | 'wait' | 'reprobe' | 'keys' | 'folder-files' | 'folder-mapping' | 'later' | 'import';

/** A failure that passes by itself: the vendor or the network, not the source's address. */
const PASSING: ReadonlySet<string> = new Set(['rate_limit', 'server', 'network', 'unknown']);

export function nextStep(s: HubSource, state: SourceState): NextStep {
  switch (state) {
    case 'healthy':
      return 'none';
    case 'imported':
      return 'import';
    case 'disabled':
      return 'enable';
    case 'paused':
      return 'family';
    case 'never':
      return 'wait';
    case 'silent':
      return s.atsType === 'FOLDER' ? 'folder-files' : 'reprobe';
    case 'erroring':
    case 'failing': {
      const status = s.lastFetchStatus ?? '';
      if (s.atsType === 'FOLDER') return status === 'bad_payload' ? 'folder-mapping' : 'folder-files';
      if (status === 'auth' && keyed(s.atsType)) return 'keys';
      // One failed answer from a busy vendor is waited out; a streak of them is not.
      if (state === 'erroring' && PASSING.has(status)) return 'later';
      return 'reprobe';
    }
  }
}

/** What became of the postings a source brought in. */
export interface SourceCounts {
  /** Stored in the last 30 days. */
  stored30: number;
  /** Stored in the last seven days. */
  new7: number;
  /** Scored and not dismissed, of the 30 days' rows. */
  kept30: number;
  /** Dismissed in the 30 days, the deleted ones by their kept key (dismissed_posting) included. */
  dismissed30: number;
}

export const NO_COUNTS: SourceCounts = { stored30: 0, new7: 0, kept30: 0, dismissed30: 0 };

export interface SourceRow {
  source: HubSource;
  state: SourceState;
  step: NextStep;
  /** Answers in the last TICK_DAYS days. */
  ticks: number;
  failures: number;
  /** Postings the source listed in those answers, before any filter. */
  read: number;
  lastFailure: Tick | null;
  medianMs: number | null;
  counts: SourceCounts;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

function failed(t: Tick): boolean {
  return isFailureStatus(t.status as FetchStatus);
}

export function sourceRow(source: HubSource, ticks: readonly Tick[], counts: SourceCounts, now: Date): SourceRow {
  const since = now.getTime() - TICK_DAYS * DAY_MS;
  const recent = ticks.filter((t) => t.at.getTime() >= since);
  const state = stateOf(source, now);
  return {
    source,
    state,
    step: nextStep(source, state),
    ticks: recent.length,
    failures: recent.filter(failed).length,
    read: recent.reduce((sum, t) => sum + (failed(t) ? 0 : t.count), 0),
    lastFailure: ticks.find(failed) ?? null,
    medianMs: median(recent.filter((t) => !failed(t)).map((t) => t.ms)),
    counts,
  };
}

/** The hub's order: what needs a look first, then by what a source brought in. */
export function orderRows(rows: readonly SourceRow[]): SourceRow[] {
  const rank = (s: SourceState) => SOURCE_STATES.indexOf(s);
  return [...rows].sort(
    (a, b) =>
      rank(a.state) - rank(b.state) ||
      b.counts.kept30 - a.counts.kept30 ||
      b.counts.stored30 - a.counts.stored30 ||
      a.source.name.localeCompare(b.source.name),
  );
}

export const SHOWS = ['attention', 'all'] as const;
export type Show = (typeof SHOWS)[number];

export function parseShow(raw: string | undefined): Show {
  return raw === 'attention' ? 'attention' : 'all';
}

export function shownRows(rows: readonly SourceRow[], show: Show): SourceRow[] {
  return show === 'attention' ? rows.filter((r) => ATTENTION.has(r.state)) : [...rows];
}

export interface HubTotals {
  sources: number;
  byState: Record<SourceState, number>;
  attention: number;
  read: number;
  stored30: number;
  kept30: number;
  /** When the last walk started, of any kind. */
  lastWalkAt: Date | null;
  /** Walks in the last TICK_DAYS days, and how many of them failed as a whole. */
  walks: number;
  walksFailed: number;
}

export function hubTotals(rows: readonly SourceRow[], walks: readonly { startedAt: Date; status: string }[], now: Date): HubTotals {
  const byState = Object.fromEntries(SOURCE_STATES.map((s) => [s, 0])) as Record<SourceState, number>;
  for (const r of rows) byState[r.state]++;
  const since = now.getTime() - TICK_DAYS * DAY_MS;
  const recent = walks.filter((w) => w.startedAt.getTime() >= since);
  return {
    sources: rows.length,
    byState,
    attention: rows.filter((r) => ATTENTION.has(r.state)).length,
    read: rows.reduce((n, r) => n + r.read, 0),
    stored30: rows.reduce((n, r) => n + r.counts.stored30, 0),
    kept30: rows.reduce((n, r) => n + r.counts.kept30, 0),
    lastWalkAt: walks.reduce<Date | null>((m, w) => (m === null || w.startedAt > m ? w.startedAt : m), null),
    walks: recent.length,
    walksFailed: recent.filter((w) => w.status === 'FAILED').length,
  };
}
