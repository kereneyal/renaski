import type { AtsType, Job, JobStatus } from '../generated/prisma/client';
import type { FitWeights } from '../fit/weighted';
import type { LinkableClaim } from '../fit/claim-links';
import { loadLinkableClaims } from '../fit/store';
import { prisma } from '../db';
import { logger } from '../logger';
import { classifyJob } from '../classifier';
import { companyForPrompt } from '../employer';
import { listActiveProfiles } from '../profiles';
import { isBlankProfile } from '../profile-guards';
import { getFitWeights, getSettings } from '../settings';
import { buildVerdicts, mergeVerdicts, type FitScoring } from './verdict-merge';
import { saveJobScores } from './score-store';
import { mergeAiLocation, type StoredPlace } from './location-merge';
import { handPickedSource, statusAfterRescore } from './rescore-status';
import { placeLocked, readManualEdits } from './manual-edits';

/** `sourceConfig` rides along because a folder of saved postings is told from a folder of rows by it (rescore-status.ts). */
export type ClassifiableJob = Job & { company: { name: string; atsType: AtsType; sourceConfig: unknown; watched?: boolean } };

/**
 * What the weighted score reads off a stored row (ADR 1012): its date when the
 * source gave one, and whether it came through a warm channel — a watched
 * company, or a posting the person brought.
 */
export function storedFitScoring(
  job: Pick<Job, 'postedAt' | 'postedAtKnown'> & { company: { atsType: AtsType; sourceConfig: unknown; watched?: boolean } },
  weights: FitWeights,
  now: Date,
  claims?: readonly LinkableClaim[],
): FitScoring {
  return {
    claims,
    weights,
    postedAt: job.postedAt,
    dated: job.postedAtKnown,
    warm: job.company.watched === true || handPickedSource(job.company),
    now,
  };
}

/** What became of one re-score: the caller says it, so a press that changed nothing is not silent. */
export type Rescored =
  /** A verdict was formed and stored; `status` and `fitScore` are the job's after it. */
  | { kind: 'scored'; status: JobStatus; fitScore: number }
  /** Two-stage scoring: the prefilter turned the posting away, so no verdict was formed. `status` as above. */
  | { kind: 'prefiltered'; status: JobStatus }
  /** No running search has a stack or role types to score against. */
  | { kind: 'no-search' }
  /** No engine answered; `reason` is the provider's one line, '' when it gave none. */
  | { kind: 'failed'; reason: string };

/**
 * Classifies one stored job against every active search and writes the scores
 * back (ADR 0028). Used by the per-job "Re-classify" button and by manual job
 * entry. With `keepStatus` the row's status is left alone; otherwise
 * `statusAfterRescore` decides: a job is dismissed only when EVERY search
 * rejects it, and never when it is Applied, Saved, or a posting the user
 * pasted or saved as a file — a dismissed row is deleted a month on. A
 * posting the two-stage prefilter turns away is no search's, as in
 * "Save & re-classify" (reclassify-job.ts): its status follows the same rule
 * and its stored verdict stays as the last reading.
 */
export async function classifyExistingJob(
  job: ClassifiableJob,
  opts: { keepStatus: boolean },
): Promise<Rescored> {
  const started = Date.now();
  // Blank searches are dropped here exactly as in the tick and in
  // "Re-classify all" (issue #50) — otherwise this path, and only this path,
  // would store a vibes-based verdict next to the real ones.
  const profiles = (await listActiveProfiles()).filter((p) => !isBlankProfile(p));
  if (profiles.length === 0) {
    logger.warn({ jobId: job.id }, 'classify-existing: no usable active search');
    return { kind: 'no-search' };
  }
  const { classifierMode } = await getSettings();
  let reason = '';
  const outcome = await classifyJob(
    {
      title: job.title,
      companyName: companyForPrompt(job.employer, job.company),
      location: job.location,
      place: { workplace: job.workplace, countries: job.countries, regions: job.regions },
      description: job.description,
      postedAt: job.postedAt,
    },
    profiles,
    classifierMode,
    {
      jobId: job.id,
      onError: (why) => {
        reason = why;
      },
      approvedOnly: true,
    },
  );
  if (outcome.preFiltered) {
    const status = opts.keepStatus ? job.status : statusAfterRescore(job.status, false, handPickedSource(job.company));
    if (status !== job.status) await prisma.job.update({ where: { id: job.id }, data: { status } });
    logger.info({ jobId: job.id, status }, 'classify-existing: the prefilter turned it away');
    return { kind: 'prefiltered', status };
  }
  if (outcome.results.size === 0) return { kind: 'failed', reason };

  const place = placeAfterScoring(job, outcome.location);
  const { verdicts } = buildVerdicts(outcome.results, profiles, job, place, storedFitScoring(job, await getFitWeights(), new Date(), await loadLinkableClaims()));
  const merged = mergeVerdicts(verdicts);
  if (!merged) return { kind: 'failed', reason };

  const status = opts.keepStatus ? job.status : statusAfterRescore(job.status, merged.kept, handPickedSource(job.company));

  await saveJobScores(job, merged, verdicts, status, place);
  logger.info(
    { jobId: job.id, searches: profiles.length, kept: merged.kept, ms: Date.now() - started },
    'classify-existing: scored',
  );
  return { kind: 'scored', status, fitScore: merged.winner.classification.fit_score };
}

/**
 * The place a re-score stores: the classifier's reading merged into the
 * row's (ADR 0032), unless the person corrected the place (ADR 1076) — a
 * correction is never written over, and the verdict reads it as it is.
 */
export function placeAfterScoring(
  job: Pick<Job, 'workplace' | 'countries' | 'regions' | 'locationSource' | 'manualEdits'>,
  ai: Parameters<typeof mergeAiLocation>[1],
): StoredPlace {
  const stored = storedPlace(job);
  return placeLocked(readManualEdits(job.manualEdits)) ? stored : mergeAiLocation(stored, ai);
}

/** The row's own columns as the merge's starting point (ADR 0031 wrote them). */
export function storedPlace(job: Pick<Job, 'workplace' | 'countries' | 'regions' | 'locationSource'>): StoredPlace {
  return {
    workplace: job.workplace,
    countries: job.countries,
    regions: job.regions,
    source: job.locationSource as StoredPlace['source'],
  };
}

/**
 * The same call with nobody waiting on it — for a pasted posting whose
 * reader wants the comparison, not the fit score. The score lands on the job
 * page whenever the classifier answers; a failure is logged, never surfaced.
 */
export function classifyInBackground(job: ClassifiableJob): void {
  void classifyExistingJob(job, { keepStatus: true }).catch((err) => {
    logger.error({ err, jobId: job.id }, 'classify-existing: background run failed');
  });
}
