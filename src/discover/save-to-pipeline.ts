/*
 * Idempotent Save-to-Pipeline handoff from Job Discovery into the canonical
 * Renaski `Job` pipeline (ADR 1065).
 *
 * Handoff Journey:
 * DiscoverListing (/discover)
 * -> Save to pipeline (creates or links canonical `Job` with status=SAVED, pipelineStage='reviewing')
 * -> Optional AI fit evaluation (`classifyExistingJob`, non-blocking if AI is unavailable)
 * -> Achievement matching & Resume Tailoring (`/jobs/:id/tailoring`)
 * -> Interview Rounds, Story Pack, and Interview Practice (`/interviews/:id/stories`, `/interviews/:id/practice`)
 */

import { JobStatus } from '../generated/prisma/client';
import { prisma, retryOnUniqueViolation } from '../db';
import { recordEvent } from '../audit/store';
import { withApplyLinkFlags } from '../apply-link';
import { toDbBigInt } from '../fingerprint';
import { classifyExistingJob, type ClassifiableJob } from '../jobs/classify-existing';
import { logger } from '../logger';
import { canonicalPostingId } from '../posting-id';
import { normalizeUrlKey, urlKeyNeedle } from '../text-utils';
import { sourceFamily } from '../web/source-groups';
import {
  transitionResultState,
  type DiscoverResultState,
  type DismissReason,
} from './lifecycle';

export type SaveDiscoveredListingResult =
  | {
      ok: true;
      kind: 'existing' | 'created';
      jobId: number;
      classified: boolean;
    }
  | {
      ok: false;
      reason: 'listing_not_found' | 'no_source';
    };

export interface SaveToPipelineOptions {
  profileId?: number | null;
  /** Whether to run `classifyExistingJob` after saving (default true; non-fatal if AI fails). */
  classify?: boolean;
  /** Optional custom classifier function for deterministic tests. */
  classifyFn?: (
    job: ClassifiableJob,
    opts?: { keepStatus?: boolean },
  ) => Promise<{ kind: string }>;
}

const JOB_INCLUDE = {
  company: {
    select: {
      name: true,
      atsType: true,
      sourceConfig: true,
      watched: true,
    },
  },
} as const;

/**
 * Save a `DiscoverListing` into the canonical `Job` table, or link it to an
 * already-stored `Job` if one exists by `savedJobId`, `(companyId, externalId)`,
 * or canonical URL.
 *
 * Guarantees:
 * - Idempotent across repeated clicks or concurrent requests (`retryOnUniqueViolation`).
 * - Succeeds even when no AI provider is configured or when AI classification throws.
 */
export async function saveDiscoveredListingToPipeline(
  listingId: number,
  options: SaveToPipelineOptions = {},
): Promise<SaveDiscoveredListingResult> {
  const now = new Date();

  const txResult = await retryOnUniqueViolation(() =>
    prisma.$transaction(async (tx) => {
      const listing = await tx.discoverListing.findUnique({
        where: { id: listingId },
        include: {
          sources: {
            orderBy: { firstSeenAt: 'asc' },
          },
        },
      });

      if (!listing) {
        return { ok: false as const, reason: 'listing_not_found' as const };
      }

      if (listing.sources.length === 0) {
        return { ok: false as const, reason: 'no_source' as const };
      }

      // 1. Check if already linked via listing.savedJobId
      let existingJob: ClassifiableJob | null = null;
      if (listing.savedJobId !== null) {
        existingJob = await tx.job.findUnique({
          where: { id: listing.savedJobId },
          include: JOB_INCLUDE,
        });
      }

      // 2. Check if any DiscoverSourceListing matches an existing Job by (companyId, externalId)
      if (!existingJob) {
        for (const src of listing.sources) {
          const found = await tx.job.findUnique({
            where: {
              companyId_externalId: {
                companyId: src.companyId,
                externalId: src.externalId,
              },
            },
            include: JOB_INCLUDE,
          });
          if (found) {
            existingJob = found;
            break;
          }
        }
      }

      // 3. Check if an existing Job shares the same canonical URL or canonicalPostingId
      if (!existingJob && listing.canonicalUrl) {
        const needle = urlKeyNeedle(listing.canonicalUrl);
        const targetUrlKey = normalizeUrlKey(listing.canonicalUrl);
        const targetPostingId = canonicalPostingId(listing.canonicalUrl);

        if (needle) {
          const urlCandidates = await tx.job.findMany({
            where: { url: { contains: needle, mode: 'insensitive' } },
            include: JOB_INCLUDE,
            orderBy: { id: 'asc' },
            take: 20,
          });
          existingJob =
            urlCandidates.find((j) => {
              if (targetPostingId && canonicalPostingId(j.url) === targetPostingId) return true;
              if (targetUrlKey && normalizeUrlKey(j.url) === targetUrlKey) return true;
              return false;
            }) ?? null;
        }
      }

      let kind: 'existing' | 'created' = 'existing';
      let job: ClassifiableJob;

      if (existingJob) {
        // Ensure existing job is promoted to SAVED (unless already APPLIED) and has a pipelineStage
        const nextStatus =
          existingJob.status === JobStatus.APPLIED ? JobStatus.APPLIED : JobStatus.SAVED;
        const nextStage = existingJob.pipelineStage ?? 'reviewing';

        if (existingJob.status !== nextStatus || existingJob.pipelineStage !== nextStage) {
          job = await tx.job.update({
            where: { id: existingJob.id },
            data: {
              status: nextStatus,
              pipelineStage: nextStage,
            },
            include: JOB_INCLUDE,
          });
        } else {
          job = existingJob;
        }
      } else {
        kind = 'created';
        // Pick preferred source (vendor ATS over aggregator)
        const primarySource =
          listing.sources.find((s) => sourceFamily(s.provider) === 'vendor') ??
          listing.sources[0]!;

        const locationSource =
          listing.locationConfidence === 'source_structured'
            ? 'structured'
            : listing.locationConfidence.startsWith('parsed')
              ? 'parsed'
              : null;

        const description =
          listing.descriptionText.trim().length > 0
            ? listing.descriptionText
            : `${listing.title} at ${listing.employerName} (${listing.primaryLocation || 'location unspecified'})`;

        const postedAt =
          listing.postedAtKnown && listing.postedAt ? listing.postedAt : listing.firstSeenAt;

        job = await tx.job.create({
          data: {
            companyId: primarySource.companyId,
            externalId: primarySource.externalId,
            employerKey: listing.employerKey,
            title: listing.title,
            url: listing.canonicalUrl,
            location: listing.primaryLocation || listing.rawLocation,
            workplace: listing.workplace,
            countries: listing.countries,
            regions: listing.regions,
            locationSource,
            description,
            descriptionSimhash: toDbBigInt(listing.descriptionSimhash),
            postedAt,
            postedAtKnown: listing.postedAtKnown,
            status: JobStatus.SAVED,
            pipelineStage: 'reviewing',
            redFlags: withApplyLinkFlags([], { url: listing.canonicalUrl, pasted: false }),
          },
          include: JOB_INCLUDE,
        });
      }

      // Link DiscoverListing.savedJobId -> job.id
      if (listing.savedJobId !== job.id) {
        await tx.discoverListing.update({
          where: { id: listing.id },
          data: { savedJobId: job.id },
        });
      }

      // Update DiscoverResult state to SAVED for the active profile (and any other profile referencing this listing)
      const existingResults = await tx.discoverResult.findMany({
        where: { listingId: listing.id },
      });

      for (const res of existingResults) {
        const nextSnap = transitionResultState(
          {
            state: res.state as DiscoverResultState,
            dismissReason: (res.dismissReason as DismissReason | null) ?? null,
            seenAt: res.seenAt,
            savedAt: res.savedAt,
            dismissedAt: res.dismissedAt,
          },
          { type: 'save_to_pipeline' },
          now,
        );
        await tx.discoverResult.update({
          where: { id: res.id },
          data: {
            state: nextSnap.state,
            dismissReason: nextSnap.dismissReason,
            dismissedAt: nextSnap.dismissedAt,
            seenAt: nextSnap.seenAt,
            savedAt: nextSnap.savedAt,
          },
        });
      }

      if (
        options.profileId &&
        !existingResults.some((r) => r.profileId === options.profileId)
      ) {
        await tx.discoverResult.create({
          data: {
            profileId: options.profileId,
            listingId: listing.id,
            state: 'SAVED',
            firstMatchedAt: now,
            lastMatchedAt: now,
            seenAt: now,
            savedAt: now,
          },
        });
      }

      return {
        ok: true as const,
        kind,
        job,
      };
    }),
  );

  if (!txResult.ok) {
    return txResult;
  }

  const { kind, job } = txResult;
  let classified = job.fitScore !== null;

  if (options.classify !== false && (kind === 'created' || job.fitScore === null)) {
    const runClassify = options.classifyFn ?? classifyExistingJob;
    try {
      const verdict = await runClassify(job, { keepStatus: true });
      classified = verdict.kind === 'scored';
    } catch (err) {
      logger.warn(
        { err, jobId: job.id, listingId },
        'discover: AI fit classification failed after saving to pipeline; job remains saved',
      );
      classified = false;
    }
  }

  await recordEvent({
    actor: 'user',
    action: 'discover.listing.saved',
    entityType: 'job',
    entityId: job.id,
    details: {
      listingId,
      kind,
      classified,
    },
  });

  return {
    ok: true,
    kind,
    jobId: job.id,
    classified,
  };
}
