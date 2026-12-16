import { AtsType, JobStatus } from '../generated/prisma/client';
import { prisma } from '../db';
import { getSettings, pausedFamilies } from '../settings';
import type { CatalogRow } from '../source-catalog/reconcile';
import { CATALOG_ROW } from '../source-catalog/store';
import { NO_COUNTS, TICK_DAYS, ticksBySource, WALK_RUNS, type HubSource, type RunRow, type SourceCounts, type Tick } from './model';

/*
 * The source health hub's reads (ADR 1035). Reads only: no source is asked
 * anything, and nothing here writes a row.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const COUNT_DAYS = 30;
const NEW_DAYS = 7;
/** The walks a page reads: a month of hourly ticks and a little more. */
const RUN_DAYS = 30;

/** Rows that are no source to watch: a pasted job's home, a page the person pastes from the browser. */
const NOT_SOURCES: AtsType[] = [AtsType.MANUAL, AtsType.BROWSER_PAGE];

async function loadSources(where: { id?: number } = {}): Promise<HubSource[]> {
  const [rows, settings] = await Promise.all([
    prisma.company.findMany({
      where: { ...where, atsType: { notIn: NOT_SOURCES } },
      select: { id: true, name: true, atsType: true, active: true, createdAt: true, lastFetchStatus: true, consecutiveFailures: true, lastOkAt: true, lastFetchedAt: true },
      orderBy: { id: 'asc' },
    }),
    getSettings(),
  ]);
  const paused = new Set<string>(pausedFamilies(settings));
  return rows.map((r) => ({ ...r, atsType: r.atsType as string, familyPaused: paused.has(r.atsType) }));
}

/** Every source's counts in one grouped read per number, never a query a source. */
async function loadCounts(ids: number[], now: Date): Promise<Map<number, SourceCounts>> {
  const month = new Date(now.getTime() - COUNT_DAYS * DAY_MS);
  const week = new Date(now.getTime() - NEW_DAYS * DAY_MS);
  const inIds = { companyId: { in: ids } };
  const [stored, fresh, kept, dismissed, forgotten] = await Promise.all([
    prisma.job.groupBy({ by: ['companyId'], where: { ...inIds, fetchedAt: { gte: month } }, _count: { _all: true } }),
    prisma.job.groupBy({ by: ['companyId'], where: { ...inIds, fetchedAt: { gte: week } }, _count: { _all: true } }),
    prisma.job.groupBy({
      by: ['companyId'],
      where: { ...inIds, fetchedAt: { gte: month }, fitScore: { not: null }, status: { not: JobStatus.DISMISSED } },
      _count: { _all: true },
    }),
    prisma.job.groupBy({ by: ['companyId'], where: { ...inIds, fetchedAt: { gte: month }, status: JobStatus.DISMISSED }, _count: { _all: true } }),
    // A dismissed posting deleted a month on keeps its key (#474): it was dismissed all the same.
    prisma.dismissedPosting.groupBy({ by: ['companyId'], where: { ...inIds, seenAt: { gte: month } }, _count: { _all: true } }),
  ]);
  const out = new Map<number, SourceCounts>();
  const add = (rows: { companyId: number; _count: { _all: number } }[], key: keyof SourceCounts) => {
    for (const r of rows) {
      const c = out.get(r.companyId) ?? { ...NO_COUNTS };
      c[key] += r._count._all;
      out.set(r.companyId, c);
    }
  };
  add(stored, 'stored30');
  add(fresh, 'new7');
  add(kept, 'kept30');
  add(dismissed, 'dismissed30');
  add(forgotten, 'dismissed30');
  return out;
}

async function loadWalks(now: Date, days = RUN_DAYS, take?: number): Promise<(RunRow & { status: string })[]> {
  return prisma.cronRun.findMany({
    take,
    where: { name: { in: [...WALK_RUNS] }, startedAt: { gte: new Date(now.getTime() - days * DAY_MS) } },
    select: { id: true, startedAt: true, status: true, stats: true },
    orderBy: { startedAt: 'desc' },
  });
}

export interface HubData {
  sources: HubSource[];
  /** What the catalog needs of each row, and the rows that ever brought a job (ADR 1056). */
  catalog: CatalogRow[];
  withJobs: Set<number>;
  ticks: Map<number, Tick[]>;
  counts: Map<number, SourceCounts>;
  walks: { startedAt: Date; status: string }[];
}

export async function loadHub(now = new Date()): Promise<HubData> {
  const [sources, walks, catalog, withJobs] = await Promise.all([
    loadSources(),
    loadWalks(now),
    prisma.company.findMany({ select: CATALOG_ROW, where: { atsType: { notIn: NOT_SOURCES } } }),
    prisma.job.groupBy({ by: ['companyId'] }),
  ]);
  const counts = await loadCounts(sources.map((s) => s.id), now);
  return {
    sources,
    catalog,
    withJobs: new Set(withJobs.map((j) => j.companyId)),
    ticks: ticksBySource(walks, sources),
    counts,
    walks: walks.map((w) => ({ startedAt: w.startedAt, status: w.status })),
  };
}

/** The most runs the drawer reads: a week of hourly ticks, with room for manual and folder runs. */
const RECENT_RUNS_MAX = 400;

/** Every source's answers over the hub's tick window (TICK_DAYS), newest first — Company monitoring's drawer (ADR 1055). */
export async function loadRecentTicks(now = new Date()): Promise<Map<number, Tick[]>> {
  // A folder watched under the launcher writes a run seconds after each save, so the read is bounded by count as well as by days.
  const [sources, walks] = await Promise.all([loadSources(), loadWalks(now, TICK_DAYS, RECENT_RUNS_MAX)]);
  return ticksBySource(walks, sources);
}

/** How many of a source's newest postings its page links to. */
const RECENT_JOBS = 10;

export interface RecentJob {
  id: number;
  title: string;
  status: JobStatus;
  fitScore: number | null;
  fetchedAt: Date;
}

export interface SourceDetail {
  source: HubSource;
  ticks: Tick[];
  counts: SourceCounts;
  recent: RecentJob[];
}

/** One source and every answer of it the kept runs hold; null for a row that is no source. */
export async function loadSourceDetail(id: number, now = new Date()): Promise<SourceDetail | null> {
  const [source] = await loadSources({ id });
  if (!source) return null;
  // Older rows name a source by name, so the others are needed to tell whose a name is.
  const [all, walks, counts, recent] = await Promise.all([
    loadSources(),
    loadWalks(now),
    loadCounts([id], now),
    prisma.job.findMany({
      where: { companyId: id },
      select: { id: true, title: true, status: true, fitScore: true, fetchedAt: true },
      orderBy: { fetchedAt: 'desc' },
      take: RECENT_JOBS,
    }),
  ]);
  return { source, ticks: ticksBySource(walks, all).get(id) ?? [], counts: counts.get(id) ?? { ...NO_COUNTS }, recent };
}
