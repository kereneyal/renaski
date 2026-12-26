import { getSettings } from '../settings';
import { mayScoreAutomatically } from '../jobs/scoring-decision';
import { recordCronRun, type CronStats } from '../jobs/cron-run';
import { runFetchJob, type FetchJobOptions } from '../jobs/fetch-job';
import { isAggregator } from './source-groups';
import {
  activeFetchRun,
  createFetchRun,
  isFetchRunCancelled,
  recordSource,
  startFetchRun,
  updateFetchRun,
  type FetchRun,
  type FetchScope,
} from './fetch-runs';

/**
 * "Fetch now": the hourly tick started from the dashboard — one at a time,
 * in the web process, recorded as a 'fetch-now' CronRun (the re-classify
 * pattern). While the pipeline is paused the run still fetches, but stores
 * new jobs unscored: paused means no AI spend. The /runs button asks every
 * due source; the wizard's test search asks the aggregators alone, where
 * the user said they work (docs/onboarding-sources.md, Decision B). A press
 * while one runs joins it.
 */
export async function beginFetchNow(
  opts: { backUrl: string; scope?: FetchScope } & Pick<FetchJobOptions, 'places'>,
): Promise<FetchRun> {
  const scope = opts.scope ?? 'every';
  const settings = await getSettings();
  // No await between the guard and the create — a double submit lands on the same run.
  const active = activeFetchRun();
  if (active) return active;
  // ADR 1079: the progress page says "stored unscored" whenever automatic scoring would not run.
  const run = createFetchRun({ classify: mayScoreAutomatically(settings), backUrl: opts.backUrl, scope });
  startFetchRun(run.id, async () => {
    let stats: CronStats | undefined;
    await recordCronRun('fetch-now', async () => {
      const out = await runFetchJob({
        manual: true,
        only:
          typeof scope === 'object'
            ? 'companyIds' in scope
              ? (c: { id: number }) => scope.companyIds.includes(c.id)
              : (c: { id: number }) => c.id === scope.companyId
            : scope === 'aggregators'
              ? isAggregator
              : undefined,
        places: opts.places,
        isCancelled: async () => isFetchRunCancelled(run.id),
        onSource: (p) => recordSource(run.id, p),
        onProcessing: () => updateFetchRun(run.id, { stage: 'store' }),
      });
      const companyIdsCsv = typeof scope === 'object' && 'companyIds' in scope ? scope.companyIds.join(',') : undefined;
      const enriched = {
        ...out,
        stats: {
          ...out.stats,
          runId: run.id,
          ...(opts.backUrl === '/welcome' ? { onboarding: true } : {}),
          ...(companyIdsCsv ? { companyIdsCsv } : {}),
        },
      };
      stats = enriched.stats;
      return enriched;
    });
    updateFetchRun(run.id, { stage: 'done', stats });
  });
  return run;
}
