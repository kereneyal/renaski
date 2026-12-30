import { CronRunStatus, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { logger } from '../logger';
import { withCorrelation } from '../audit/correlation';
import type { WordedCount } from '../web/runs-summary';

/** Every job that writes a run row: /runs and the Overview word each through the catalog (`runs-summary.ts:runName`). */
export type RunName =
  | 'fetch'
  | 'fetch-now'
  | 'folder-watch'
  | 'hn-hiring'
  | 'import'
  | 'digest'
  | 'stale-applications'
  | 'cleanup'
  | 'discovery'
  | 'gmail-daily'
  | 'pack'
  | 'reclassify-all'
  | 'score-unscored';

/** One source's answer in a fetch tick — which boards took the time and which failed (docs/onboarding-sources.md §1). */
export type SourceStat = {
  name: string;
  /** The source's row id; absent on rows stored before ADR 1035, which are matched by name. */
  id?: number;
  status: string;
  count: number;
  ms: number;
  /** The source's `atsType`, so a folder's status is said in a folder's words; absent on rows stored before it. */
  kind?: string;
};

/** A run's facts as stored. `undefined` is a key one of a job's returns leaves out: JSON drops it. */
export type CronStats = Record<string, number | string | boolean | null | undefined | SourceStat[]>;

/** The keys of a stats shape whose value is a number, over every shape a job returns. */
export type CountsOf<T> = T extends unknown ? { [K in keyof T]-?: [NonNullable<T[K]>] extends [never] ? never : NonNullable<T[K]> extends number ? K : never }[keyof T] : never;

/** The stats of every shape a task may return. */
type StatsIn<R> = R extends { stats: infer S } ? S : never;

/**
 * A task's stats hold no count /runs has no words for: `tsc` names such a
 * count at the task that writes it — a job's return and a literal written
 * inline at `recordCronRun` alike (#606, #622).
 */
type Worded<N extends RunName, R> = { stats: Partial<Record<Exclude<CountsOf<StatsIn<R>>, WordedCount<N>>, never>> };

/**
 * Wraps a cron task with start/finish bookkeeping in the CronRun table.
 *
 * The wrapped function returns { stats } to record structured stats on the
 * row. The stats come back too: a once-script prints them for the terminal
 * that ran it.
 */
export async function recordCronRun<N extends RunName, R extends { stats: object }>(
  name: N,
  fn: () => Promise<R & Worded<N, R>>,
  /**
   * A scheduled summary: run only if no run of `name` started on this beat
   * (`claimBeat`). A run that stands down writes no row and returns null.
   */
  { oncePerBeatMs }: { oncePerBeatMs?: number } = {},
): Promise<CronStats | null> {
  const run =
    oncePerBeatMs === undefined
      ? await prisma.cronRun.create({ data: { name, status: CronRunStatus.RUNNING } })
      : await claimBeat(name, new Date(), oncePerBeatMs);
  if (run === null) {
    logger.info({ name }, 'cron-run: already ran on this beat; standing down');
    return null;
  }

  try {
    // One correlation ID per run (ADR 1003): the events the run writes read as one story.
    const ret = await withCorrelation(fn, `run-${name}-${run.id}`);
    const stats = extractStats(ret);
    await prisma.cronRun.update({
      where: { id: run.id },
      data: {
        status: CronRunStatus.OK,
        finishedAt: new Date(),
        stats: stats ?? Prisma.JsonNull,
      },
    });
    return stats;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, name, runId: run.id }, 'cron-run: task failed');
    await prisma.cronRun
      .update({
        where: { id: run.id },
        data: {
          status: CronRunStatus.FAILED,
          finishedAt: new Date(),
          errorMessage: message.slice(0, 1000),
        },
      })
      .catch((updateErr) =>
        logger.error(
          { err: updateErr, runId: run.id },
          'cron-run: failed to record failure',
        ),
      );
    throw err;
  }
}

/**
 * When the previous successful run of `name` started, or null if it has never
 * finished one. The current run's own row is still RUNNING while its task
 * executes, so a caller inside a job reads the run before it — which is what
 * "since the last one" means.
 */
export async function lastSuccessfulRunAt(name: RunName): Promise<Date | null> {
  const row = await prisma.cronRun.findFirst({
    where: { name, status: CronRunStatus.OK },
    orderBy: { startedAt: 'desc' },
    select: { startedAt: true },
  });
  return row?.startedAt ?? null;
}

/** The advisory-lock class of a beat claim, apart from the fetch lock's keys. */
const BEAT_LOCK_CLASS = 0x5245_4e41; // "RENA"

/** A run name as the second half of the lock key: a stable 31-bit number. */
function beatLockKey(name: string): number {
  let h = 0;
  for (const ch of name) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h & 0x7fff_ffff;
}

/**
 * Start a run of `name` unless one already started on this hour's beat and
 * did not fail (it finished, or is still going). The check and the new row
 * are one transaction under a transaction-scoped advisory lock, so two
 * workers on the same database that reach the beat in the same second are
 * serialised: the second waits for the first's row to commit, sees it, and
 * stands down. A restart inside the hour stands down the same way. Returns
 * the new RUNNING row, or null. `db` is for the test of two workers.
 */
export async function claimBeat(name: RunName, now: Date, withinMs: number, db: typeof prisma = prisma): Promise<{ id: number } | null> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BEAT_LOCK_CLASS}::int, ${beatLockKey(name)}::int)`;
    const taken = await tx.cronRun.findFirst({
      where: { name, status: { in: [CronRunStatus.OK, CronRunStatus.RUNNING] }, startedAt: { gt: new Date(now.getTime() - withinMs) } },
      select: { id: true },
    });
    if (taken !== null) return null;
    return tx.cronRun.create({ data: { name, status: CronRunStatus.RUNNING }, select: { id: true } });
  });
}

/** How many recent runs `lastStatsWith` looks back over for a key. */
const STATS_LOOKBACK = 50;

/**
 * The stats of the latest successful run of `name` that wrote `key`: what a
 * summary said last time (`notify/repeat-policy.ts`), kept on the run row so
 * it survives a restart and a failed run leaves it as it was.
 */
export async function lastStatsWith(name: RunName, key: string): Promise<Record<string, unknown> | null> {
  const rows = await prisma.cronRun.findMany({
    where: { name, status: CronRunStatus.OK },
    orderBy: { startedAt: 'desc' },
    take: STATS_LOOKBACK,
    select: { stats: true },
  });
  for (const row of rows) {
    const stats = row.stats;
    if (stats !== null && typeof stats === 'object' && !Array.isArray(stats) && key in stats) return stats as Record<string, unknown>;
  }
  return null;
}

function extractStats(ret: unknown): CronStats | null {
  if (
    ret &&
    typeof ret === 'object' &&
    'stats' in ret &&
    ret.stats &&
    typeof ret.stats === 'object'
  ) {
    return ret.stats as CronStats;
  }
  return null;
}
