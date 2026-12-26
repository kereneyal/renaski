import { AtsType, JobStatus, Prisma, type Job } from '../generated/prisma/client';
import { prisma } from '../db';
import { withApplyLinkFlags } from '../apply-link';
import type { MergedVerdict, ProfileVerdict } from './verdict-merge';
import type { StoredPlace } from './location-merge';
import { placeLocked, readManualEdits, scoredNow, scorePending } from './manual-edits';

/*
 * The one place a re-score is written (ADR 0028). New postings take the nested
 * create in process-jobs; everything that re-scores a row that already exists —
 * "Re-classify all", the per-job button, a pasted job — comes through here, so
 * the best-of on Job and the per-search rows can never drift apart.
 */

/** Where the posting can be applied — the same context `Job.redFlags` gets. */
export interface ApplyLinkContext {
  url: string;
  pasted: boolean;
}

/**
 * One search's verdict, as the row that keeps it. The apply-link flags are a
 * property of the posting rather than of a search, so every row carries them:
 * CLAUDE.md's invariant is that `withApplyLinkFlags` runs at every site that
 * persists `redFlags` (ADR 0023), and this is one.
 */
export function toScoreData(
  v: ProfileVerdict,
  link: ApplyLinkContext,
): Prisma.JobScoreCreateWithoutJobInput {
  return {
    profile: { connect: { id: v.profileId } },
    fitScore: v.classification.fit_score,
    locationMatch: v.classification.location_match,
    techMatch: v.classification.tech_match,
    redFlags: withApplyLinkFlags(v.classification.red_flags, link),
    summary: v.classification.summary,
    priorityRulesApplied: v.priorityRulesApplied,
    // ADR 1012: how the code summed it; a verdict on the model's number alone keeps none.
    breakdown: v.classification.breakdown ? (v.classification.breakdown as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
  };
}

/**
 * Write the winning search's numbers onto the Job row and replace that job's
 * per-search rows in one transaction.
 *
 * The rows are deleted and re-created rather than upserted: a search that has
 * since been switched off must lose its verdict, or the job page would show a
 * score from a hunt that is no longer running. Only the searches in `verdicts`
 * survive, which is exactly the roster that produced this reply.
 */
export async function saveJobScores(
  job: Pick<Job, 'id' | 'url' | 'manualEdits'> & { company: { atsType: AtsType } },
  merged: MergedVerdict,
  verdicts: ProfileVerdict[],
  status: JobStatus,
  /** The posting's place after the model's block was merged in (ADR 0032); omitted = untouched. */
  place?: StoredPlace,
): Promise<void> {
  const c = merged.winner.classification;
  // What the verdict was formed on: a correction saved since (ADR 1076) leaves the score pending.
  const formedOn = readManualEdits(job.manualEdits).scorePendingSince;
  await prisma.$transaction(async (tx) => {
    // The row as it stands now, locked: a correction saved while the classifier ran is read, never overwritten.
    const [now] = await tx.$queryRaw<{ url: string; manualEdits: unknown }[]>`SELECT "url", "manualEdits" FROM "job" WHERE "id" = ${job.id} FOR UPDATE`;
    const edits = readManualEdits(now?.manualEdits ?? null);
    const keepPlace = placeLocked(edits);
    const current = scorePending(edits) && edits.scorePendingSince === formedOn;
    const link = { url: now?.url ?? job.url, pasted: job.company.atsType === AtsType.MANUAL };
    await tx.jobScore.deleteMany({ where: { jobId: job.id } });
    await tx.job.update({
      where: { id: job.id },
      data: {
        ...(current && { manualEdits: scoredNow(edits) as unknown as Prisma.InputJsonValue }),
        ...(place && !keepPlace && {
          workplace: place.workplace,
          countries: place.countries,
          regions: place.regions,
          locationSource: place.source,
        }),
        fitScore: c.fit_score,
        salaryMin: c.salary_min,
        salaryMax: c.salary_max,
        salaryCurrency: c.salary_currency,
        salaryPeriod: c.salary_period,
        techMatch: c.tech_match,
        redFlags: withApplyLinkFlags(c.red_flags, link),
        summary: c.summary,
        status,
        priorityRulesApplied: merged.winner.priorityRulesApplied,
        scores: { create: verdicts.map((v) => toScoreData(v, link)) },
      },
    });
  });
}
