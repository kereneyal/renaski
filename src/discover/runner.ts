/*
 * Manual Discovery Search Runner (ADR 1065).
 *
 * Key Invariants:
 * - Zero LLM calls during search execution. Retrieval, title matching, location
 *   filtering, normalization, and 4-stage deduplication are 100% deterministic.
 * - Refuses to run unless the user has explicitly reviewed and approved at least
 *   one included title phrase (`profile.titlesApproved === true`).
 * - Bounded concurrency (5 workers) across approved public ATS boards.
 * - Comeet remains completely excluded unless `AppSettings.discoverComeetEnabled === true`
 *   AND `'COMEET'` is not in `disabledSources`.
 * - Partial-failure & BrokenRun isolation: failed sources never discard successful
 *   results from healthy sources, and never mark existing listings stale or closed.
 */

import type { Company, DiscoverProfile } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { createLimiter } from '../concurrency';
import { HttpError } from '../http';
import { tryAdvisoryLock, type FetchLock } from '../jobs/fetch-lock';
import { emitDiscoveryTelemetry, emitErrorTelemetry } from '../telemetry/hooks';
import {
  classifyFetchCount,
  classifyFetchError,
  healthUpdate,
  isFailureStatus,
  type FetchStatus,
} from '../fetchers/source-health';
import {
  resolveDiscoveryAdapter,
  type DiscoveryAdapterContext,
  type DiscoveryBoardTarget,
  type JobSourceAdapter,
} from './adapter';
import { isComeetPilotBoard, parseComeetBoardToken } from './comeet';
import { scoreDiscoverResultsForProfile } from './fit-service';
import {
  matchesDiscoveryLocation,
  resolveDiscoveryLocation,
} from './location-primary';
import { normalizeDiscoveryCandidate } from './normalize';
import { profileAcceptsTitle } from './occupation-fit';
import { matchTitle } from './titles';
import {
  discoverProfileLockKey,
  finalizeInterruptedDiscoverRun,
  getDiscoverProfile,
  getDiscoverRun,
  ingestDiscoverySourceBatch,
  readListingOccupations,
  recoverStaleDiscoverRunsForProfile,
  type DiscoverRunWithSources,
  type IngestCandidateEntry,
} from './store';

const DEFAULT_CONCURRENCY = 5;

export { discoverProfileLockKey };

export class DiscoverRunGuardError extends Error {
  constructor(
    message: string,
    readonly code: 'profile_not_found' | 'titles_not_approved' | 'no_sources' | 'run_in_progress',
  ) {
    super(message);
    this.name = 'DiscoverRunGuardError';
  }
}

export interface DiscoverRunProgress {
  runId: number;
  profileId: number;
  sourcesTotal: number;
  sourcesDone: number;
  sourcesSucceeded: number;
  sourcesFailed: number;
  jobsFetched: number;
  jobsMatched: number;
  jobsNew: number;
  jobsDeduped: number;
}

export interface RunManualDiscoveryOptions {
  concurrency?: number;
  /** Optional custom adapter resolver for deterministic offline unit/integration tests. */
  resolveAdapter?: (
    target: DiscoveryBoardTarget,
    ctx: DiscoveryAdapterContext,
  ) => JobSourceAdapter | null;
  /** Optional explicit board list override for unit/integration tests. */
  boards?: readonly Company[];
  /** Optional custom per-profile lock acquirer for deterministic unit tests. */
  acquireProfileLock?: (profileId: number) => Promise<FetchLock | null>;
  onProgress?: (progress: DiscoverRunProgress) => void;
  trigger?: 'manual' | 'scheduled';
}

/** Recorded when a run finds no active source for the profile: nothing is read, and nothing is seeded. */
export const NO_ACTIVE_SOURCES_NOTE =
  'No active sources for this profile: nothing was read. Add or enable sources explicitly (starter-pack preview, then confirm).';

/**
 * Determine overall run status from per-source outcomes:
 * - 'OK': 0 failed sources
 * - 'PARTIAL': >=1 succeeded source and failure ratio <= 50% (or < 4 total sources queried)
 * - 'FAILED' (BrokenRun): 0 succeeded sources, or > 50% of sources failed when >= 4 sources queried
 */
export function classifyRunStatus(counts: {
  sourcesQueried: number;
  sourcesSucceeded: number;
  sourcesFailed: number;
}): 'OK' | 'PARTIAL' | 'FAILED' {
  if (counts.sourcesQueried === 0) return 'OK';
  if (counts.sourcesSucceeded === 0) return 'FAILED';
  if (counts.sourcesFailed === 0) return 'OK';
  if (counts.sourcesQueried >= 4 && counts.sourcesFailed / counts.sourcesQueried > 0.5) {
    return 'FAILED';
  }
  return 'PARTIAL';
}

/*
 * A discovery run reads the sources that already exist and are active. It never
 * creates, activates or reactivates a Company row, and it never imports a
 * starter pack: catalog expansion belongs to the starter-pack flow (preview,
 * conflict review, explicit confirmation). An unattended run once inserted 118
 * active rows from the il-product catalog (incident, 2026-12-08).
 */
async function loadEligibleBoardsForProfile(
  profile: DiscoverProfile,
  settings: { disabledSources: readonly string[]; discoverComeetEnabled: boolean },
): Promise<DiscoveryBoardTarget[]> {
  const disabled = new Set(settings.disabledSources.map((s) => s.toUpperCase()));
  const enabledFilter =
    profile.enabledSources.length > 0
      ? new Set(profile.enabledSources.map((s) => s.toUpperCase()))
      : null;

  const rows = await prisma.company.findMany({
    where: { active: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });

  const targets: DiscoveryBoardTarget[] = [];
  for (const row of rows) {
    const isComeetRow =
      row.atsType === 'CAREER_PAGE' && parseComeetBoardToken(row.atsToken) !== null;
    const provider = isComeetRow ? 'COMEET' : row.atsType;

    if (provider === 'COMEET' && (!settings.discoverComeetEnabled || !isComeetPilotBoard(row.atsToken))) continue;
    if (disabled.has(provider)) continue;
    if (enabledFilter && !enabledFilter.has(provider)) continue;

    targets.push({
      companyId: row.id,
      companyName: row.name,
      atsType: row.atsType,
      atsToken: row.atsToken,
      provider,
    });
  }

  return targets;
}

export interface BoardCoordinatorHooks {
  profile: Pick<
    DiscoverProfile,
    'id' | 'includedTitles' | 'excludedTerms' | 'countries' | 'regions' | 'cities' | 'workplace'
  > & { occupationIds?: readonly string[] };
  runId: number;
  targets: readonly { target: DiscoveryBoardTarget; adapter: JobSourceAdapter }[];
  adapterCtx: DiscoveryAdapterContext;
  concurrency: number;
  progress: DiscoverRunProgress;
  errors: string[];
  onProgress?: (progress: DiscoverRunProgress) => void;
  ingestBatch?: typeof ingestDiscoverySourceBatch;
  recordSourceRun?: (entry: {
    runId: number;
    companyId: number;
    provider: string;
    boardToken: string;
    status: FetchStatus;
    httpStatus: number | null;
    durationMs: number;
    jobsFetched: number;
    jobsMatched: number;
    errorKind: string | null;
    errorDetail: string | null;
  }) => Promise<void>;
  updateCompanyHealth?: (companyId: number, status: FetchStatus, rawFetchedCount: number) => Promise<void>;
}

/**
 * Executes board fetches concurrently (bounded by `concurrency`) while serializing
 * canonical DB ingestion (`createLimiter(1)`) so cross-source duplicates merge
 * deterministically without racing on the listing pool.
 */
export async function runDiscoveryBoardCoordinator(hooks: BoardCoordinatorHooks): Promise<void> {
  const limit = createLimiter(hooks.concurrency);
  const ingestLimit = createLimiter(1);
  const ingestBatch = hooks.ingestBatch ?? ingestDiscoverySourceBatch;
  const recordSourceRun =
    hooks.recordSourceRun ??
    (async (data) => {
      await prisma.discoverSourceRun.create({ data });
    });
  const updateCompanyHealth =
    hooks.updateCompanyHealth ??
    (async (companyId, status, rawFetchedCount) => {
      try {
        const comp = await prisma.company.findUnique({
          where: { id: companyId },
          select: { consecutiveFailures: true },
        });
        if (comp) {
          await prisma.company.update({
            where: { id: companyId },
            data: healthUpdate(
              status,
              comp.consecutiveFailures,
              isFailureStatus(status) ? null : rawFetchedCount,
              new Date(),
            ),
          });
        }
      } catch {
        // Non-fatal if company row was removed concurrently
      }
    });

  await Promise.all(
    hooks.targets.map(({ target, adapter }) =>
      limit(async () => {
        const started = Date.now();
        let status: FetchStatus = 'unknown';
        let httpStatus: number | null = null;
        let errorKind: string | null = null;
        let errorDetail: string | null = null;
        let rawFetchedCount = 0;
        let matchedCount = 0;

        try {
          const fetched = await adapter.fetchCandidates(target, hooks.adapterCtx);
          rawFetchedCount = fetched.rawFetchedCount;
          status = classifyFetchCount(rawFetchedCount);

          const allBoardExternalIds = new Set(
            fetched.candidates.map((c) => c.externalId.trim()),
          );
          const matchedEntries: IngestCandidateEntry[] = [];

          for (const rawCandidate of fetched.candidates) {
            const titleVerdict = matchTitle(rawCandidate.title, {
              includedTitles: hooks.profile.includedTitles,
              excludedTerms: hooks.profile.excludedTerms,
            });
            // ADR 1083: a title read as one of the profile's occupations is taken too.
            if (!titleVerdict.accepted && !profileAcceptsTitle(rawCandidate.title, hooks.profile)) continue;

            const normalized = normalizeDiscoveryCandidate(rawCandidate);
            const locMatches = matchesDiscoveryLocation(
              {
                primaryText: normalized.primaryLocation,
                countries: normalized.countries,
                regions: normalized.regions,
                city: normalized.city,
                workplace: normalized.workplace,
                confidence: normalized.locationConfidence,
              },
              {
                countries: hooks.profile.countries,
                regions: hooks.profile.regions,
                cities: hooks.profile.cities,
                workplace: hooks.profile.workplace,
              },
            );
            if (!locMatches) continue;

            matchedEntries.push({
              candidate: normalized,
              matchedTitle: titleVerdict.matchedInclude,
            });
          }

          matchedCount = matchedEntries.length;
          const ingested = await ingestLimit(() =>
            ingestBatch({
              profileId: hooks.profile.id,
              companyId: target.companyId,
              provider: fetched.provider,
              boardToken: target.atsToken,
              entries: matchedEntries,
              allBoardExternalIds,
              listedInFull: fetched.listedInFull,
              fetchStatus: status,
            }),
          );

          hooks.progress.sourcesSucceeded++;
          hooks.progress.jobsFetched += rawFetchedCount;
          hooks.progress.jobsMatched += matchedCount;
          hooks.progress.jobsNew += ingested.jobsNew;
          hooks.progress.jobsDeduped += ingested.jobsDeduped;
        } catch (err) {
          status = classifyFetchError(err);
          if (status === 'not_modified') {
            hooks.progress.sourcesSucceeded++;
          } else {
            hooks.progress.sourcesFailed++;
            errorKind = status;
            if (err instanceof HttpError) {
              httpStatus = err.status;
            }
            errorDetail = (err instanceof Error ? err.message : String(err)).slice(0, 240);
            hooks.errors.push(`${target.companyName} (${target.provider ?? target.atsType}): ${status}`);
          }
        } finally {
          const durationMs = Date.now() - started;
          hooks.progress.sourcesDone++;
          hooks.onProgress?.({ ...hooks.progress });

          await recordSourceRun({
            runId: hooks.runId,
            companyId: target.companyId,
            provider: target.provider ?? target.atsType,
            boardToken: target.atsToken,
            status,
            httpStatus,
            durationMs,
            jobsFetched: rawFetchedCount,
            jobsMatched: matchedCount,
            errorKind,
            errorDetail,
          });

          await updateCompanyHealth(target.companyId, status, rawFetchedCount);
        }
      }),
    ),
  );
}

/**
 * Execute a deterministic manual discovery run for a Search Profile.
 */
export async function runManualDiscovery(
  profileId: number,
  options: RunManualDiscoveryOptions = {},
): Promise<DiscoverRunWithSources> {
  const profile = await getDiscoverProfile(profileId);
  if (!profile) {
    throw new DiscoverRunGuardError(`Search profile ${profileId} not found`, 'profile_not_found');
  }
  if (!profile.titlesApproved || profile.includedTitles.length === 0) {
    throw new DiscoverRunGuardError(
      'Review and approve included job titles before running discovery',
      'titles_not_approved',
    );
  }

  // Listings stored before ADR 1083, or under an older taxonomy: read by code, bounded.
  await readListingOccupations().catch(() => 0);

  const appSettings = await prisma.appSettings.findUnique({
    where: { id: 1 },
    select: { disabledSources: true, discoverComeetEnabled: true },
  });
  const disabledSources = appSettings?.disabledSources ?? [];
  const comeetEnabled = appSettings?.discoverComeetEnabled ?? false;

  const targets: DiscoveryBoardTarget[] = options.boards
    ? options.boards
        .map((b) => {
          const isComeet =
            b.atsType === 'CAREER_PAGE' && parseComeetBoardToken(b.atsToken) !== null;
          return {
            companyId: b.id,
            companyName: b.name,
            atsType: b.atsType,
            atsToken: b.atsToken,
            provider: isComeet ? 'COMEET' : b.atsType,
          };
        })
        .filter((t) => {
          if (t.provider === 'COMEET' && (!comeetEnabled || !isComeetPilotBoard(t.atsToken))) return false;
          if (disabledSources.map((s) => s.toUpperCase()).includes(t.provider)) return false;
          if (
            profile.enabledSources.length > 0 &&
            !profile.enabledSources.map((s) => s.toUpperCase()).includes(t.provider)
          ) {
            return false;
          }
          return true;
        })
    : await loadEligibleBoardsForProfile(profile, {
        disabledSources,
        discoverComeetEnabled: comeetEnabled,
      });

  const adapterCtx: DiscoveryAdapterContext = {
    comeetEnabled,
    disabledSources,
    shouldFetchDetail: (preview) => {
      if (!profileAcceptsTitle(preview.title, profile)) return false;
      const locResolved = resolveDiscoveryLocation({
        primaryLocation: preview.primaryLocation,
        structuredCountries: preview.structuredCountries,
        workplace: preview.workplace,
      });
      return matchesDiscoveryLocation(locResolved, {
        countries: profile.countries,
        regions: profile.regions,
        cities: profile.cities,
        workplace: profile.workplace,
      });
    },
  };

  const resolve = options.resolveAdapter ?? resolveDiscoveryAdapter;
  const runnableTargets = targets
    .map((target) => ({ target, adapter: resolve(target, adapterCtx) }))
    .filter((entry): entry is { target: DiscoveryBoardTarget; adapter: JobSourceAdapter } => entry.adapter !== null);

  const acquireLock =
    options.acquireProfileLock ??
    ((id: number) => tryAdvisoryLock(discoverProfileLockKey(id)));
  const profileLock = await acquireLock(profile.id);
  if (!profileLock) {
    throw new DiscoverRunGuardError(
      'A discovery search is already running for this profile.',
      'run_in_progress',
    );
  }

  let completedRun: Awaited<ReturnType<typeof getDiscoverRun>> = null;

  try {
    await recoverStaleDiscoverRunsForProfile(profile.id, { lockAlreadyHeld: true });

    const runRow = await prisma.discoverRun.create({
      data: {
        profileId: profile.id,
        status: 'RUNNING',
        sourcesQueried: runnableTargets.length,
      },
    });

    const errors: string[] = [];
    let finalized = false;
    const runStartedMs = Date.now();

    try {
      const progress: DiscoverRunProgress = {
        runId: runRow.id,
        profileId: profile.id,
        sourcesTotal: runnableTargets.length,
        sourcesDone: 0,
        sourcesSucceeded: 0,
        sourcesFailed: 0,
        jobsFetched: 0,
        jobsMatched: 0,
        jobsNew: 0,
        jobsDeduped: 0,
      };
      options.onProgress?.({ ...progress });

      await runDiscoveryBoardCoordinator({
        profile,
        runId: runRow.id,
        targets: runnableTargets,
        adapterCtx,
        concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
        progress,
        errors,
        onProgress: options.onProgress,
      });

      const finalStatus = classifyRunStatus({
        sourcesQueried: progress.sourcesTotal,
        sourcesSucceeded: progress.sourcesSucceeded,
        sourcesFailed: progress.sourcesFailed,
      });

      const finishedAt = new Date();
      await prisma.discoverRun.update({
        where: { id: runRow.id },
        data: {
          status: finalStatus,
          finishedAt,
          sourcesQueried: progress.sourcesTotal,
          sourcesSucceeded: progress.sourcesSucceeded,
          sourcesFailed: progress.sourcesFailed,
          jobsFetched: progress.jobsFetched,
          jobsMatched: progress.jobsMatched,
          jobsNew: progress.jobsNew,
          jobsDeduped: progress.jobsDeduped,
          errorSummary:
            errors.length > 0
              ? errors.slice(0, 8).join('; ')
              : progress.sourcesTotal === 0
                ? NO_ACTIVE_SOURCES_NOTE
                : null,
        },
      });
      finalized = true;

      await prisma.discoverProfile.update({
        where: { id: profile.id },
        data: { lastRunAt: finishedAt },
      });

      await recordEvent({
        actor: 'user',
        action: 'discover.run.completed',
        entityType: 'discover_run',
        entityId: runRow.id,
        details: {
          profileId: profile.id,
          status: finalStatus,
          sourcesQueried: progress.sourcesTotal,
          sourcesSucceeded: progress.sourcesSucceeded,
          sourcesFailed: progress.sourcesFailed,
          jobsFetched: progress.jobsFetched,
          jobsMatched: progress.jobsMatched,
          jobsNew: progress.jobsNew,
        },
      });

      completedRun = (await getDiscoverRun(runRow.id))!;
      void emitDiscoveryTelemetry({
        trigger: options.trigger ?? 'manual',
        status: finalStatus,
        sourcesTotal: progress.sourcesTotal,
        sourcesSucceeded: progress.sourcesSucceeded,
        sourcesFailed: progress.sourcesFailed,
        jobsMatched: progress.jobsMatched,
        durationMs: Date.now() - runStartedMs,
      });
    } catch (err) {
      void emitErrorTelemetry('fetch', 'fetch_network');
      if (!finalized) {
        await finalizeInterruptedDiscoverRun(runRow.id, { error: err }).catch(() => undefined);
      }
      throw err;
    }
  } finally {
    await profileLock.release();
  }

  await scoreDiscoverResultsForProfile(profile.id, { limit: 100 }).catch(() => undefined);
  return completedRun!;
}
