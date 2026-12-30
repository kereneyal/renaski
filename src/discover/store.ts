/*
 * Prisma persistence store for Job Discovery (ADR 1065):
 * - DiscoverProfile CRUD and explicit title-approval gate
 * - Idempotent 4-stage deduplicated ingestion (DiscoverListing + DiscoverSourceListing)
 * - Listing liveness tracking (active -> stale -> closed only on full-board ok misses)
 * - DiscoverResult state transitions (NEW, SEEN, SAVED, DISMISSED with structured reasons)
 */

import type {
  DiscoverListing,
  DiscoverProfile,
  DiscoverResult,
  DiscoverRun,
  DiscoverSourceListing,
  DiscoverSourceRun,
  Prisma,
  Workplace,
} from '../generated/prisma/client';
import { prisma, retryOnUniqueViolation } from '../db';
import { recordEvent } from '../audit/store';
import { invalidateSuggestionsOnProfileEdit } from './adaptive-service';
import { fromDbBigInt, toDbBigInt } from '../fingerprint';
import { isFailureStatus, type FetchStatus } from '../fetchers/source-health';
import { tryAdvisoryLock, type FetchLock } from '../jobs/fetch-lock';
import { isProfileWorkplace, type WorkplaceCode } from '../location';
import {
  canonicalizeDiscoveryUrl,
  decideDiscoveryDedupe,
  selectEarliestPostedAt,
  selectPreferredCanonicalUrl,
  type ExistingListingForDedupe,
} from './dedupe';
import {
  isDismissReason,
  transitionListingLiveness,
  transitionResultState,
  type DiscoverResultState,
  type DismissReason,
  type ListingLifecycle,
} from './lifecycle';
import { normalizeTitleText } from './titles';
import { occupationColumns } from '../occupations/listing';
import { occupationWhere, type OccupationFilter } from './occupation-filter';
import { TAXONOMY } from '../occupations/taxonomy';
import {
  buildDailyReview,
  FINISHED_RUN_STATES,
  reviewWindow,
  type DailyReview,
  type ReviewWindow,
} from './daily-review';
import type { NormalizedDiscoveryCandidate } from './normalize';
import { cleanLicenses, cleanOccupationIds } from './occupation-fit';

const MAX_EXPERIENCE_YEARS = 60;

export interface DiscoverProfileInput {
  name: string;
  seedRole?: string | null;
  careerSourceId?: number | null;
  includedTitles: readonly string[];
  excludedTerms: readonly string[];
  titlesApproved?: boolean;
  countries?: readonly string[];
  regions?: readonly string[];
  cities?: readonly string[];
  workplace?: readonly string[];
  seniority?: readonly string[];
  enabledSources?: readonly string[];
  /** ADR 1083: occupation ids, and what the seeker brings; null = not stated. */
  occupationIds?: readonly string[];
  experienceYears?: number | null;
  hasDegree?: boolean | null;
  licenses?: readonly string[];
}

/** A stated number of years, whole and in range; anything else is "not stated". */
function cleanYears(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_EXPERIENCE_YEARS ? v : null;
}

function seekerData(input: DiscoverProfileInput) {
  return {
    occupationIds: cleanOccupationIds(input.occupationIds ?? []),
    experienceYears: cleanYears(input.experienceYears),
    hasDegree: input.hasDegree ?? null,
    licenses: cleanLicenses(input.licenses ?? []),
  };
}

function cleanPhrases(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    const key = normalizeTitleText(clean, true);
    if (clean.length > 0 && key.length > 0 && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function cleanCodes(items: readonly string[] | undefined, upper = true): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = (upper ? raw.trim().toUpperCase() : raw.trim());
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function cleanWorkplaces(items: readonly string[] | undefined): Workplace[] {
  if (!items) return [];
  const seen = new Set<Workplace>();
  const out: Workplace[] = [];
  for (const raw of items) {
    const upper = raw.trim().toUpperCase();
    if (isProfileWorkplace(upper) && !seen.has(upper)) {
      seen.add(upper);
      out.push(upper);
    }
  }
  return out;
}

export async function listDiscoverProfiles(): Promise<DiscoverProfile[]> {
  return prisma.discoverProfile.findMany({
    orderBy: [{ active: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }],
  });
}

export async function getDiscoverProfile(id: number): Promise<DiscoverProfile | null> {
  return prisma.discoverProfile.findUnique({ where: { id } });
}

export async function createDiscoverProfile(input: DiscoverProfileInput): Promise<DiscoverProfile> {
  const includedTitles = cleanPhrases(input.includedTitles);
  const excludedTerms = cleanPhrases(input.excludedTerms);
  const titlesApproved = Boolean(input.titlesApproved && includedTitles.length > 0);
  const countries = cleanCodes(input.countries ?? ['IL'], true);

  const profile = await prisma.discoverProfile.create({
    data: {
      name: input.name.trim() || 'Israel Tech Discovery',
      seedRole: input.seedRole?.trim() || null,
      careerSourceId: input.careerSourceId ?? null,
      includedTitles,
      excludedTerms,
      titlesApproved,
      titlesApprovedAt: titlesApproved ? new Date() : null,
      countries: countries.length > 0 ? countries : ['IL'],
      regions: cleanCodes(input.regions, true),
      cities: cleanCodes(input.cities, false),
      workplace: cleanWorkplaces(input.workplace),
      seniority: cleanCodes(input.seniority, false),
      enabledSources: cleanCodes(input.enabledSources, true),
      ...seekerData(input),
      active: true,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'discover.profile.created',
    entityType: 'discover_profile',
    entityId: profile.id,
    details: { titles: includedTitles.length, approved: titlesApproved },
  });

  return profile;
}

export async function updateDiscoverProfile(
  id: number,
  input: DiscoverProfileInput,
): Promise<DiscoverProfile | null> {
  const existing = await getDiscoverProfile(id);
  if (!existing) return null;

  const includedTitles = cleanPhrases(input.includedTitles);
  const excludedTerms = cleanPhrases(input.excludedTerms);
  const titlesChanged =
    includedTitles.join('\n') !== existing.includedTitles.join('\n') ||
    excludedTerms.join('\n') !== existing.excludedTerms.join('\n');

  const titlesApproved =
    includedTitles.length > 0 &&
    (input.titlesApproved === true || (!titlesChanged && existing.titlesApproved));

  const countries = cleanCodes(input.countries ?? existing.countries, true);

  const updated = await prisma.discoverProfile.update({
    where: { id },
    data: {
      name: input.name.trim() || existing.name,
      seedRole: input.seedRole !== undefined ? input.seedRole?.trim() || null : existing.seedRole,
      careerSourceId:
        input.careerSourceId !== undefined ? input.careerSourceId : existing.careerSourceId,
      includedTitles,
      excludedTerms,
      titlesApproved,
      titlesApprovedAt: titlesApproved ? existing.titlesApprovedAt ?? new Date() : null,
      countries: countries.length > 0 ? countries : ['IL'],
      regions: input.regions !== undefined ? cleanCodes(input.regions, true) : existing.regions,
      cities: input.cities !== undefined ? cleanCodes(input.cities, false) : existing.cities,
      workplace:
        input.workplace !== undefined ? cleanWorkplaces(input.workplace) : existing.workplace,
      seniority:
        input.seniority !== undefined ? cleanCodes(input.seniority, false) : existing.seniority,
      enabledSources:
        input.enabledSources !== undefined
          ? cleanCodes(input.enabledSources, true)
          : existing.enabledSources,
      // The editor always posts these four; a caller that leaves them out keeps what is stored.
      ...(input.occupationIds !== undefined ? seekerData(input) : {}),
    },
  });

  await invalidateSuggestionsOnProfileEdit(updated.id).catch(() => 0);

  await recordEvent({
    actor: 'user',
    action: 'discover.profile.updated',
    entityType: 'discover_profile',
    entityId: updated.id,
    details: { titles: includedTitles.length, approved: titlesApproved },
  });

  return updated;
}

export async function approveDiscoverProfileTitles(
  id: number,
  titles: { includedTitles: readonly string[]; excludedTerms: readonly string[] },
): Promise<DiscoverProfile | null> {
  const existing = await getDiscoverProfile(id);
  if (!existing) return null;

  const includedTitles = cleanPhrases(titles.includedTitles);
  const excludedTerms = cleanPhrases(titles.excludedTerms);
  if (includedTitles.length === 0) {
    return null;
  }

  const now = new Date();
  const updated = await prisma.discoverProfile.update({
    where: { id },
    data: {
      includedTitles,
      excludedTerms,
      titlesApproved: true,
      titlesApprovedAt: now,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'discover.titles.approved',
    entityType: 'discover_profile',
    entityId: updated.id,
    details: { includedCount: includedTitles.length, excludedCount: excludedTerms.length },
  });

  return updated;
}

export async function deleteDiscoverProfile(id: number): Promise<boolean> {
  const existing = await getDiscoverProfile(id);
  if (!existing) return false;
  await prisma.discoverProfile.delete({ where: { id } });
  await recordEvent({
    actor: 'user',
    action: 'discover.profile.deleted',
    entityType: 'discover_profile',
    entityId: id,
  });
  return true;
}

export interface IngestCandidateEntry {
  candidate: NormalizedDiscoveryCandidate;
  matchedTitle: string | null;
}

export interface IngestSourceBatchInput {
  profileId: number;
  companyId: number;
  provider: string;
  boardToken: string;
  entries: readonly IngestCandidateEntry[];
  /** All externalIds seen on the board during this fetch (before profile title/location filtering) for accurate liveness tracking. */
  allBoardExternalIds: ReadonlySet<string>;
  listedInFull: boolean;
  fetchStatus: FetchStatus;
  now?: Date;
  /** Optional test hook invoked inside the candidate transaction after listing/source persistence and before DiscoverResult persistence. */
  beforeResultPersist?: (ctx: { listingId: number; externalId: string }) => Promise<void> | void;
}

export interface IngestSourceBatchResult {
  jobsNew: number;
  jobsDeduped: number;
  listingIds: number[];
}

function toDedupeShape(
  row: DiscoverListing & { sources: DiscoverSourceListing[] },
): ExistingListingForDedupe {
  return {
    id: row.id,
    canonicalUrl: row.canonicalUrl,
    canonicalUrlKey: row.canonicalUrlKey,
    title: row.title,
    normalizedTitle: row.normalizedTitle,
    employerName: row.employerName,
    employerKey: row.employerKey,
    primaryLocation: row.primaryLocation,
    normalizedLocation: row.normalizedLocation,
    city: row.city,
    department: row.department,
    normalizedDepartment: row.normalizedDepartment,
    descriptionText: row.descriptionText,
    descriptionSimhash: fromDbBigInt(row.descriptionSimhash),
    postedAt: row.postedAt,
    postedAtKnown: row.postedAtKnown,
    sources: row.sources.map((s) => ({
      companyId: s.companyId,
      atsType: s.provider,
      externalId: s.externalId,
      url: s.sourceUrl,
    })),
  };
}

/**
 * Idempotently ingest a batch of matched candidates from one source board into
 * `DiscoverListing`, `DiscoverSourceListing`, and `DiscoverResult`.
 */
export async function ingestDiscoverySourceBatch(
  input: IngestSourceBatchInput,
): Promise<IngestSourceBatchResult> {
  const now = input.now ?? new Date();
  let jobsNew = 0;
  let jobsDeduped = 0;
  const listingIds: number[] = [];

  if (input.entries.length > 0) {
    const externalIds = input.entries.map((e) => e.candidate.externalId);
    const urlKeys = input.entries
      .map((e) => canonicalizeDiscoveryUrl(e.candidate.url).canonicalUrlKey)
      .filter((k): k is string => k !== null);
    const employerKeys = [
      ...new Set(
        input.entries
          .map((e) => e.candidate.employerKey)
          .filter((k): k is string => k !== null),
      ),
    ];

    const orClauses: Prisma.DiscoverListingWhereInput[] = [
      {
        sources: {
          some: {
            companyId: input.companyId,
            externalId: { in: externalIds },
          },
        },
      },
    ];
    if (urlKeys.length > 0) {
      orClauses.push({ canonicalUrlKey: { in: urlKeys } });
    }
    if (employerKeys.length > 0) {
      orClauses.push({ employerKey: { in: employerKeys } });
    }

    const existingRows = await prisma.discoverListing.findMany({
      where: { OR: orClauses },
      include: { sources: true },
    });

    const pool: ExistingListingForDedupe[] = existingRows.map(toDedupeShape);

    for (const { candidate, matchedTitle } of input.entries) {
      const urlInfo = canonicalizeDiscoveryUrl(candidate.url);
      let attempt = 0;

      const outcome = await retryOnUniqueViolation(async () => {
        attempt++;
        return prisma.$transaction(async (tx) => {
          // On a P2002 retry (cross-profile race), re-read from tx so we see the
          // row committed by the competing transaction instead of repeating the insert.
          let candidatePool = pool;
          if (attempt > 1) {
            const retryOr: Prisma.DiscoverListingWhereInput[] = [
              {
                sources: {
                  some: {
                    companyId: input.companyId,
                    externalId: candidate.externalId,
                  },
                },
              },
            ];
            if (urlInfo.canonicalUrlKey !== null) {
              retryOr.push({ canonicalUrlKey: urlInfo.canonicalUrlKey });
            }
            if (candidate.employerKey !== null) {
              retryOr.push({ employerKey: candidate.employerKey });
            }
            const freshRows = await tx.discoverListing.findMany({
              where: { OR: retryOr },
              include: { sources: true },
            });
            candidatePool = freshRows.map(toDedupeShape);
          }

          const decision = decideDiscoveryDedupe(candidate, urlInfo, candidatePool);

          let targetListingId: number;
          let addedNewListing = false;
          let dedupedCount = 0;
          let createdPoolEntry: ExistingListingForDedupe | null = null;
          let updatedListingFields: Partial<ExistingListingForDedupe> | null = null;

          if (
            decision.action === 'update_existing_source' ||
            decision.action === 'merge_by_canonical_url' ||
            decision.action === 'merge_cross_source_composite'
          ) {
            targetListingId = decision.listingId;
            if (decision.stage === 2 || decision.stage === 3) {
              dedupedCount = 1;
            }

            const existingInPool = candidatePool.find((p) => p.id === targetListingId)!;
            const primarySourceAts = existingInPool.sources[0]?.atsType ?? input.provider;
            const preferredUrl = selectPreferredCanonicalUrl(
              { url: existingInPool.canonicalUrl, atsType: primarySourceAts },
              { url: candidate.url, atsType: input.provider },
            );
            const earliestPosted = selectEarliestPostedAt(
              { postedAt: existingInPool.postedAt, postedAtKnown: existingInPool.postedAtKnown },
              { postedAt: candidate.postedAt, postedAtKnown: candidate.postedAtKnown },
            );
            const richerDescription =
              candidate.descriptionText.length > existingInPool.descriptionText.length
                ? candidate.descriptionText
                : existingInPool.descriptionText;
            const nextSimhash =
              candidate.descriptionText.length >= existingInPool.descriptionText.length
                ? candidate.descriptionSimhash
                : existingInPool.descriptionSimhash;

            await tx.discoverListing.update({
              where: { id: targetListingId },
              data: {
                canonicalUrl: preferredUrl.canonicalUrl,
                canonicalUrlKey: preferredUrl.canonicalUrlKey,
                descriptionText: richerDescription,
                descriptionSimhash: toDbBigInt(nextSimhash),
                ...occupationColumns({
                  title: existingInPool.title,
                  department: candidate.department,
                  descriptionText: richerDescription,
                  employmentType: candidate.employmentType,
                }),
                postedAt: earliestPosted.postedAt,
                postedAtKnown: earliestPosted.postedAtKnown,
                lastSeenAt: now,
                sourceUpdatedAt: candidate.sourceUpdatedAt ?? now,
                lifecycle: 'active',
                consecutiveMisses: 0,
                staleAt: null,
                closedAt: null,
              },
            });

            await tx.discoverSourceListing.upsert({
              where: {
                companyId_externalId: {
                  companyId: candidate.companyId,
                  externalId: candidate.externalId,
                },
              },
              update: {
                listingId: targetListingId,
                sourceUrl: candidate.url,
                applyUrl: candidate.applyUrl,
                rawLocation: candidate.rawLocation,
                primaryLocation: candidate.primaryLocation,
                department: candidate.department,
                postedAt: candidate.postedAt,
                postedAtKnown: candidate.postedAtKnown,
                sourceUpdatedAt: candidate.sourceUpdatedAt,
                contentHash: candidate.contentHash,
                lastSeenAt: now,
                consecutiveMisses: 0,
                lifecycle: 'active',
              },
              create: {
                listingId: targetListingId,
                companyId: candidate.companyId,
                provider: input.provider,
                boardToken: input.boardToken,
                externalId: candidate.externalId,
                sourceUrl: candidate.url,
                applyUrl: candidate.applyUrl,
                rawLocation: candidate.rawLocation,
                primaryLocation: candidate.primaryLocation,
                department: candidate.department,
                postedAt: candidate.postedAt,
                postedAtKnown: candidate.postedAtKnown,
                sourceUpdatedAt: candidate.sourceUpdatedAt,
                contentHash: candidate.contentHash,
                firstSeenAt: now,
                lastSeenAt: now,
                consecutiveMisses: 0,
                lifecycle: 'active',
              },
            });

            updatedListingFields = {
              canonicalUrl: preferredUrl.canonicalUrl,
              canonicalUrlKey: preferredUrl.canonicalUrlKey,
              descriptionText: richerDescription,
              descriptionSimhash: nextSimhash,
              postedAt: earliestPosted.postedAt,
              postedAtKnown: earliestPosted.postedAtKnown,
            };
          } else {
            const candidateDupOfId =
              decision.action === 'flag_possible_duplicate' ? decision.candidateDupOfId : null;

            const created = await tx.discoverListing.create({
              data: {
                canonicalUrl: urlInfo.canonicalUrl,
                canonicalUrlKey: urlInfo.canonicalUrlKey,
                title: candidate.title,
                normalizedTitle: candidate.normalizedTitle,
                employerName: candidate.employerName,
                employerKey: candidate.employerKey,
                primaryLocation: candidate.primaryLocation,
                rawLocation: candidate.rawLocation,
                normalizedLocation: candidate.normalizedLocation,
                city: candidate.city,
                countries: candidate.countries,
                regions: candidate.regions,
                workplace: candidate.workplace,
                locationConfidence: candidate.locationConfidence,
                department: candidate.department,
                normalizedDepartment: candidate.normalizedDepartment,
                employmentType: candidate.employmentType,
                seniority: candidate.seniority,
                descriptionText: candidate.descriptionText,
                contentHash: candidate.contentHash,
                descriptionSimhash: toDbBigInt(candidate.descriptionSimhash),
                ...occupationColumns(candidate),
                postedAt: candidate.postedAt,
                postedAtKnown: candidate.postedAtKnown,
                firstSeenAt: now,
                lastSeenAt: now,
                sourceUpdatedAt: candidate.sourceUpdatedAt,
                lifecycle: 'active',
                consecutiveMisses: 0,
                candidateDupOfId,
                sources: {
                  create: {
                    companyId: candidate.companyId,
                    provider: input.provider,
                    boardToken: input.boardToken,
                    externalId: candidate.externalId,
                    sourceUrl: candidate.url,
                    applyUrl: candidate.applyUrl,
                    rawLocation: candidate.rawLocation,
                    primaryLocation: candidate.primaryLocation,
                    department: candidate.department,
                    postedAt: candidate.postedAt,
                    postedAtKnown: candidate.postedAtKnown,
                    sourceUpdatedAt: candidate.sourceUpdatedAt,
                    contentHash: candidate.contentHash,
                    firstSeenAt: now,
                    lastSeenAt: now,
                    consecutiveMisses: 0,
                    lifecycle: 'active',
                  },
                },
              },
              include: { sources: true },
            });

            targetListingId = created.id;
            addedNewListing = true;
            createdPoolEntry = toDedupeShape(created);
          }

          if (input.beforeResultPersist) {
            await input.beforeResultPersist({
              listingId: targetListingId,
              externalId: candidate.externalId,
            });
          }

          // Upsert DiscoverResult for this profile without overwriting SAVED/DISMISSED/SEEN decisions
          const existingResult = await tx.discoverResult.findUnique({
            where: {
              profileId_listingId: {
                profileId: input.profileId,
                listingId: targetListingId,
              },
            },
          });

          if (!existingResult) {
            await tx.discoverResult.create({
              data: {
                profileId: input.profileId,
                listingId: targetListingId,
                state: 'NEW',
                matchedTitle,
                matchedLocation: candidate.city ?? candidate.primaryLocation,
                firstMatchedAt: now,
                lastMatchedAt: now,
              },
            });
          } else {
            const nextSnap = transitionResultState(
              {
                state: existingResult.state as DiscoverResultState,
                dismissReason: (existingResult.dismissReason as DismissReason | null) ?? null,
                seenAt: existingResult.seenAt,
                savedAt: existingResult.savedAt,
                dismissedAt: existingResult.dismissedAt,
              },
              { type: 'rediscovered' },
              now,
            );
            await tx.discoverResult.update({
              where: { id: existingResult.id },
              data: {
                state: nextSnap.state,
                lastMatchedAt: now,
                matchedTitle: matchedTitle ?? existingResult.matchedTitle,
                matchedLocation:
                  candidate.city ?? candidate.primaryLocation ?? existingResult.matchedLocation,
              },
            });
          }

          return {
            targetListingId,
            addedNewListing,
            dedupedCount,
            createdPoolEntry,
            updatedListingFields,
          };
        });
      });

      // Commit-only updates to in-memory pool and batch counters
      listingIds.push(outcome.targetListingId);
      if (outcome.addedNewListing) {
        jobsNew++;
        if (outcome.createdPoolEntry && !pool.some((p) => p.id === outcome.createdPoolEntry!.id)) {
          pool.push(outcome.createdPoolEntry);
        }
      } else {
        jobsDeduped += outcome.dedupedCount;
        const poolTarget = pool.find((p) => p.id === outcome.targetListingId);
        if (poolTarget && outcome.updatedListingFields) {
          Object.assign(poolTarget, outcome.updatedListingFields);
          if (
            !poolTarget.sources.some(
              (s) => s.companyId === candidate.companyId && s.externalId === candidate.externalId,
            )
          ) {
            poolTarget.sources = [
              ...poolTarget.sources,
              {
                companyId: candidate.companyId,
                atsType: input.provider,
                externalId: candidate.externalId,
                url: candidate.url,
              },
            ];
          }
        }
      }
    }
  }

  // Update liveness for previously tracked listings from this source ONLY when the board was read in full and ok
  if (input.listedInFull && input.fetchStatus === 'ok') {
    const activeSources = await prisma.discoverSourceListing.findMany({
      where: {
        companyId: input.companyId,
        lifecycle: { in: ['active', 'stale'] },
      },
      include: { listing: true },
    });

    for (const src of activeSources) {
      if (input.allBoardExternalIds.has(src.externalId)) continue;
      const nextSrc = transitionListingLiveness(
        {
          lifecycle: (src.lifecycle as ListingLifecycle) || 'active',
          consecutiveMisses: src.consecutiveMisses,
          staleAt: src.listing.staleAt,
          closedAt: src.listing.closedAt,
        },
        { kind: 'absent_on_full_board_ok' },
        now,
      );

      await prisma.discoverSourceListing.update({
        where: { id: src.id },
        data: {
          lifecycle: nextSrc.lifecycle,
          consecutiveMisses: nextSrc.consecutiveMisses,
        },
      });

      // Check if all sources of the parent listing are now stale or closed
      const siblingSources = await prisma.discoverSourceListing.findMany({
        where: { listingId: src.listingId },
      });
      const anyActive = siblingSources.some((s) => s.lifecycle === 'active');
      if (!anyActive) {
        const allClosed = siblingSources.every((s) => s.lifecycle === 'closed');
        const minMisses = Math.min(...siblingSources.map((s) => s.consecutiveMisses));
        await prisma.discoverListing.update({
          where: { id: src.listingId },
          data: {
            lifecycle: allClosed ? 'closed' : 'stale',
            consecutiveMisses: minMisses,
            staleAt: src.listing.staleAt ?? now,
            closedAt: allClosed ? src.listing.closedAt ?? now : null,
          },
        });
      }
    }
  }

  return { jobsNew, jobsDeduped, listingIds };
}

export interface DiscoverResultWithListing extends DiscoverResult {
  listing: DiscoverListing & {
    sources: (DiscoverSourceListing & {
      company: { id: number; name: string; atsType: string };
    })[];
    savedJob: { id: number; status: string; pipelineStage: string | null; fitScore: number | null } | null;
    candidateDupOf: { id: number; title: string; employerName: string; primaryLocation: string } | null;
  };
}

/** What a result row carries to the page: its listing, sources, saved job and possible duplicate. */
const RESULT_WITH_LISTING = {
  listing: {
    include: {
      sources: {
        include: {
          company: { select: { id: true, name: true, atsType: true } },
        },
        orderBy: { firstSeenAt: 'asc' },
      },
      savedJob: {
        select: { id: true, status: true, pipelineStage: true, fitScore: true },
      },
      candidateDupOf: {
        select: { id: true, title: true, employerName: true, primaryLocation: true },
      },
    },
  },
} satisfies Prisma.DiscoverResultInclude;

/** Runs read to find the latest two finished scans; failures between them are skipped. */
const REVIEW_RUNS_READ = 20;

export interface DailyReviewView {
  window: ReviewWindow;
  review: DailyReview<DiscoverResultWithListing>;
}

/**
 * The daily review of one search profile (`daily-review.ts`): the results the
 * latest finished scan found, read in one query. Null before any scan finished.
 * Reads only.
 */
export async function loadDailyReview(profileId: number): Promise<DailyReviewView | null> {
  const runs = await prisma.discoverRun.findMany({
    where: { profileId, finishedAt: { not: null }, status: { in: [...FINISHED_RUN_STATES] } },
    orderBy: { finishedAt: 'desc' },
    take: REVIEW_RUNS_READ,
    select: { id: true, status: true, finishedAt: true, jobsFetched: true },
  });
  const window = reviewWindow(runs);
  if (!window) return null;
  const results = await prisma.discoverResult.findMany({
    where: {
      profileId,
      firstMatchedAt: { ...(window.from ? { gt: window.from } : {}), lte: window.to },
    },
    include: RESULT_WITH_LISTING,
  });
  return { window, review: buildDailyReview(window, results as DiscoverResultWithListing[]) };
}

export interface DiscoverResultsFilter {
  profileId: number;
  state?: 'ACTIVE' | DiscoverResultState;
  city?: string;
  workplace?: WorkplaceCode;
  provider?: string;
  query?: string;
  includeStale?: boolean;
  /** Occupation, employment type, no experience, no degree (ADR 1083). */
  occupation?: OccupationFilter;
  sort?: 'newest' | 'posted' | 'company';
  page?: number;
  pageSize?: number;
}

export interface DiscoverResultsPage {
  items: DiscoverResultWithListing[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    ACTIVE: number;
    NEW: number;
    SEEN: number;
    SAVED: number;
    DISMISSED: number;
  };
}

export async function listDiscoverResults(
  filter: DiscoverResultsFilter,
): Promise<DiscoverResultsPage> {
  const pageSize = Math.min(Math.max(filter.pageSize ?? 50, 1), 100);
  const page = Math.max(filter.page ?? 1, 1);

  const groupedCounts = await prisma.discoverResult.groupBy({
    by: ['state'],
    where: { profileId: filter.profileId },
    _count: { _all: true },
  });

  const byState: Record<string, number> = {};
  for (const row of groupedCounts) {
    byState[row.state] = row._count._all;
  }

  const counts = {
    NEW: byState['NEW'] ?? 0,
    SEEN: byState['SEEN'] ?? 0,
    SAVED: byState['SAVED'] ?? 0,
    DISMISSED: byState['DISMISSED'] ?? 0,
    ACTIVE: (byState['NEW'] ?? 0) + (byState['SEEN'] ?? 0) + (byState['SAVED'] ?? 0),
  };

  const stateTab = filter.state ?? 'ACTIVE';
  const stateClause: Prisma.DiscoverResultWhereInput =
    stateTab === 'ACTIVE'
      ? { state: { in: ['NEW', 'SEEN', 'SAVED'] } }
      : { state: stateTab };

  const listingWhere: Prisma.DiscoverListingWhereInput = {};
  if (!filter.includeStale && stateTab !== 'SAVED' && stateTab !== 'DISMISSED') {
    listingWhere.lifecycle = 'active';
  }
  if (filter.city && filter.city.trim().length > 0) {
    listingWhere.city = { equals: filter.city.trim(), mode: 'insensitive' };
  }
  if (filter.workplace && isProfileWorkplace(filter.workplace)) {
    listingWhere.workplace = filter.workplace;
  }
  if (filter.provider && filter.provider.trim().length > 0) {
    listingWhere.sources = {
      some: { provider: filter.provider.trim().toUpperCase() },
    };
  }
  if (filter.query && filter.query.trim().length > 0) {
    const q = filter.query.trim();
    listingWhere.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { employerName: { contains: q, mode: 'insensitive' } },
      { primaryLocation: { contains: q, mode: 'insensitive' } },
    ];
  }

  if (filter.occupation) {
    const and = occupationWhere(filter.occupation);
    if (and.length > 0) listingWhere.AND = and;
  }

  const where: Prisma.DiscoverResultWhereInput = {
    profileId: filter.profileId,
    ...stateClause,
    listing: listingWhere,
  };

  const orderBy: Prisma.DiscoverResultOrderByWithRelationInput[] =
    filter.sort === 'company'
      ? [{ listing: { employerName: 'asc' } }, { lastMatchedAt: 'desc' }]
      : filter.sort === 'posted'
        ? [{ listing: { postedAt: 'desc' } }, { lastMatchedAt: 'desc' }]
        : [{ lastMatchedAt: 'desc' }, { id: 'desc' }];

  const [total, items] = await Promise.all([
    prisma.discoverResult.count({ where }),
    prisma.discoverResult.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: RESULT_WITH_LISTING,
    }),
  ]);

  return {
    items: items as DiscoverResultWithListing[],
    total,
    page,
    pageSize,
    counts,
  };
}

export async function markDiscoverResultSeen(resultId: number): Promise<DiscoverResult | null> {
  const current = await prisma.discoverResult.findUnique({ where: { id: resultId } });
  if (!current) return null;

  const next = transitionResultState(
    {
      state: current.state as DiscoverResultState,
      dismissReason: (current.dismissReason as DismissReason | null) ?? null,
      seenAt: current.seenAt,
      savedAt: current.savedAt,
      dismissedAt: current.dismissedAt,
    },
    { type: 'mark_seen' },
  );

  return prisma.discoverResult.update({
    where: { id: resultId },
    data: {
      state: next.state,
      seenAt: next.seenAt,
    },
  });
}

export async function dismissDiscoverResult(
  resultId: number,
  reasonInput: string,
): Promise<DiscoverResult | null> {
  if (!isDismissReason(reasonInput)) {
    return null;
  }

  const current = await prisma.discoverResult.findUnique({ where: { id: resultId } });
  if (!current) return null;

  const next = transitionResultState(
    {
      state: current.state as DiscoverResultState,
      dismissReason: (current.dismissReason as DismissReason | null) ?? null,
      seenAt: current.seenAt,
      savedAt: current.savedAt,
      dismissedAt: current.dismissedAt,
    },
    { type: 'dismiss', reason: reasonInput },
  );

  const updated = await prisma.discoverResult.update({
    where: { id: resultId },
    data: {
      state: next.state,
      dismissReason: next.dismissReason,
      dismissedAt: next.dismissedAt,
      seenAt: next.seenAt,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'discover.result.dismissed',
    entityType: 'discover_result',
    entityId: updated.id,
    details: { listingId: updated.listingId, reason: reasonInput },
  });

  return updated;
}

export async function restoreDiscoverResult(resultId: number): Promise<DiscoverResult | null> {
  const current = await prisma.discoverResult.findUnique({ where: { id: resultId } });
  if (!current) return null;

  const next = transitionResultState(
    {
      state: current.state as DiscoverResultState,
      dismissReason: (current.dismissReason as DismissReason | null) ?? null,
      seenAt: current.seenAt,
      savedAt: current.savedAt,
      dismissedAt: current.dismissedAt,
    },
    { type: 'restore' },
  );

  const updated = await prisma.discoverResult.update({
    where: { id: resultId },
    data: {
      state: next.state,
      dismissReason: next.dismissReason,
      dismissedAt: next.dismissedAt,
      seenAt: next.seenAt,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'discover.result.restored',
    entityType: 'discover_result',
    entityId: updated.id,
    details: { listingId: updated.listingId },
  });

  return updated;
}

export type DiscoverRunWithSources = DiscoverRun & {
  sourceRuns: (DiscoverSourceRun & {
    company: { id: number; name: string; atsType: string };
  })[];
};

export async function latestDiscoverRun(
  profileId: number,
): Promise<DiscoverRunWithSources | null> {
  return prisma.discoverRun.findFirst({
    where: { profileId },
    orderBy: { startedAt: 'desc' },
    include: {
      sourceRuns: {
        include: { company: { select: { id: true, name: true, atsType: true } } },
        orderBy: [{ status: 'asc' }, { id: 'asc' }],
      },
    },
  });
}

export async function getDiscoverRun(runId: number): Promise<DiscoverRunWithSources | null> {
  return prisma.discoverRun.findUnique({
    where: { id: runId },
    include: {
      sourceRuns: {
        include: { company: { select: { id: true, name: true, atsType: true } } },
        orderBy: [{ status: 'asc' }, { id: 'asc' }],
      },
    },
  });
}

const DISCOVER_LOCK_PREFIX = 0x44534300000; // "DSC" << 20, disjoint from FETCH_LOCK_KEY

export function discoverProfileLockKey(profileId: number): number {
  return DISCOVER_LOCK_PREFIX + (Math.trunc(profileId) >>> 0);
}

export interface RecoveredRunSummary {
  status: 'OK' | 'PARTIAL' | 'FAILED';
  sourcesSucceeded: number;
  sourcesFailed: number;
  interrupted: number;
  jobsFetched: number;
  jobsMatched: number;
  errorSummary: string | null;
}

function sanitizeRecoveryError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!cleaned) return 'Unexpected discovery error';
  return cleaned.length > 300 ? `${cleaned.slice(0, 297)}...` : cleaned;
}

/**
 * Derive terminal status and consistent counters for a stale/interrupted `DiscoverRun`
 * strictly from persisted `DiscoverSourceRun` rows and `sourcesQueried`.
 * Maintains `sourcesSucceeded + sourcesFailed === sourcesQueried` (when completed <= queried).
 */
export function computeRecoveredRunSummary(
  run: Pick<DiscoverRun, 'sourcesQueried'>,
  sourceRuns: readonly Pick<
    DiscoverSourceRun,
    'status' | 'jobsFetched' | 'jobsMatched' | 'errorKind' | 'errorDetail'
  >[],
  options: { error?: unknown } = {},
): RecoveredRunSummary {
  const queried = Math.max(0, run.sourcesQueried);
  const completed = sourceRuns.length;
  const succeeded = sourceRuns.filter((sr) => !isFailureStatus(sr.status as FetchStatus)).length;
  const explicitFailed = completed - succeeded;
  const interrupted = Math.max(queried - completed, 0);
  const sourcesFailed = explicitFailed + interrupted;

  const jobsFetched = sourceRuns.reduce((sum, sr) => sum + sr.jobsFetched, 0);
  const jobsMatched = sourceRuns.reduce((sum, sr) => sum + sr.jobsMatched, 0);

  let status: 'OK' | 'PARTIAL' | 'FAILED';
  if (queried === 0 && options.error === undefined) {
    status = 'OK';
  } else if (completed >= queried && explicitFailed === 0 && options.error === undefined) {
    status = 'OK';
  } else if (succeeded > 0) {
    status = 'PARTIAL';
  } else {
    status = 'FAILED';
  }

  let errorSummary: string | null = null;
  if (status !== 'OK' || options.error !== undefined) {
    const parts: string[] = [];
    if (options.error !== undefined) {
      parts.push(`Interrupted: ${sanitizeRecoveryError(options.error)}`);
    } else if (interrupted > 0) {
      parts.push(`Run interrupted before completion (${interrupted} of ${queried} sources did not finish)`);
    } else {
      parts.push('Run interrupted before final summary was written');
    }
    const sourceErrs = sourceRuns
      .filter((sr) => isFailureStatus(sr.status as FetchStatus))
      .map((sr) => sr.errorDetail || sr.errorKind)
      .filter((s): s is string => Boolean(s && s.trim()))
      .slice(0, 4);
    if (sourceErrs.length > 0) {
      parts.push(...sourceErrs);
    }
    errorSummary = parts.join('; ');
  }

  return {
    status,
    sourcesSucceeded: succeeded,
    sourcesFailed,
    interrupted,
    jobsFetched,
    jobsMatched,
    errorSummary,
  };
}

export interface RecoveredRunRecord {
  runId: number;
  previousStatus: 'RUNNING';
  recoveredStatus: 'OK' | 'PARTIAL' | 'FAILED';
  sourcesQueried: number;
  sourcesSucceeded: number;
  sourcesFailed: number;
  interrupted: number;
}

export interface RecoverStaleRunsResult {
  lockBusy: boolean;
  recoveredCount: number;
  runs: RecoveredRunRecord[];
}

export interface RecoverStaleRunsOptions {
  now?: Date;
  lockAlreadyHeld?: boolean;
  acquireProfileLock?: (profileId: number) => Promise<FetchLock | null>;
  emitAudit?: typeof recordEvent;
}

/**
 * Recover any `DiscoverRun` rows left in `RUNNING` for `profileId`.
 * Acquires the per-profile PostgreSQL advisory lock non-blockingly unless
 * `lockAlreadyHeld` is true. Uses compare-and-set (`status = 'RUNNING'`) inside
 * a short transaction, and emits `discover.run.recovered` strictly after commit.
 */
export async function recoverStaleDiscoverRunsForProfile(
  profileId: number,
  options: RecoverStaleRunsOptions = {},
): Promise<RecoverStaleRunsResult> {
  const now = options.now ?? new Date();
  const emitAudit = options.emitAudit ?? recordEvent;

  let lock: FetchLock | null = null;
  if (!options.lockAlreadyHeld) {
    const acquire =
      options.acquireProfileLock ??
      ((id: number) => tryAdvisoryLock(discoverProfileLockKey(id)));
    lock = await acquire(profileId);
    if (!lock) {
      return { lockBusy: true, recoveredCount: 0, runs: [] };
    }
  }

  let recovered: RecoveredRunRecord[] = [];
  try {
    recovered = await prisma.$transaction(async (tx) => {
      const staleRuns = await tx.discoverRun.findMany({
        where: { profileId, status: 'RUNNING' },
        include: { sourceRuns: true },
        orderBy: { id: 'asc' },
      });

      const changed: RecoveredRunRecord[] = [];
      for (const run of staleRuns) {
        const summary = computeRecoveredRunSummary(run, run.sourceRuns);
        const cas = await tx.discoverRun.updateMany({
          where: { id: run.id, status: 'RUNNING' },
          data: {
            status: summary.status,
            finishedAt: now,
            sourcesSucceeded: summary.sourcesSucceeded,
            sourcesFailed: summary.sourcesFailed,
            jobsFetched: summary.jobsFetched,
            jobsMatched: summary.jobsMatched,
            errorSummary: summary.errorSummary,
          },
        });
        if (cas.count === 1) {
          changed.push({
            runId: run.id,
            previousStatus: 'RUNNING',
            recoveredStatus: summary.status,
            sourcesQueried: run.sourcesQueried,
            sourcesSucceeded: summary.sourcesSucceeded,
            sourcesFailed: summary.sourcesFailed,
            interrupted: summary.interrupted,
          });
        }
      }
      return changed;
    });
  } finally {
    if (lock) {
      await lock.release().catch(() => undefined);
    }
  }

  for (const item of recovered) {
    try {
      await emitAudit({
        actor: 'system',
        action: 'discover.run.recovered',
        entityType: 'discover_run',
        entityId: item.runId,
        details: {
          profileId,
          previousStatus: item.previousStatus,
          recoveredStatus: item.recoveredStatus,
          sourcesQueried: item.sourcesQueried,
          sourcesSucceeded: item.sourcesSucceeded,
          sourcesFailed: item.sourcesFailed,
          interrupted: item.interrupted,
        },
      });
    } catch {
      // Non-fatal: recovery already committed
    }
  }

  return {
    lockBusy: false,
    recoveredCount: recovered.length,
    runs: recovered,
  };
}

/**
 * Finalize an active `DiscoverRun` after a catchable runtime exception while
 * the caller still holds the profile advisory lock.
 */
export async function finalizeInterruptedDiscoverRun(
  runId: number,
  options: { error?: unknown; now?: Date; emitAudit?: typeof recordEvent } = {},
): Promise<RecoveredRunRecord | null> {
  const now = options.now ?? new Date();
  const emitAudit = options.emitAudit ?? recordEvent;

  const finalized = await prisma.$transaction(async (tx) => {
    const run = await tx.discoverRun.findUnique({
      where: { id: runId },
      include: { sourceRuns: true },
    });
    if (!run || run.status !== 'RUNNING') return null;

    const summary = computeRecoveredRunSummary(run, run.sourceRuns, {
      error: options.error,
    });
    const cas = await tx.discoverRun.updateMany({
      where: { id: run.id, status: 'RUNNING' },
      data: {
        status: summary.status,
        finishedAt: now,
        sourcesSucceeded: summary.sourcesSucceeded,
        sourcesFailed: summary.sourcesFailed,
        jobsFetched: summary.jobsFetched,
        jobsMatched: summary.jobsMatched,
        errorSummary: summary.errorSummary,
      },
    });
    if (cas.count !== 1) return null;

    return {
      profileId: run.profileId,
      record: {
        runId: run.id,
        previousStatus: 'RUNNING' as const,
        recoveredStatus: summary.status,
        sourcesQueried: run.sourcesQueried,
        sourcesSucceeded: summary.sourcesSucceeded,
        sourcesFailed: summary.sourcesFailed,
        interrupted: summary.interrupted,
      },
    };
  });

  if (!finalized) return null;

  try {
    await emitAudit({
      actor: 'system',
      action: 'discover.run.recovered',
      entityType: 'discover_run',
      entityId: finalized.record.runId,
      details: {
        profileId: finalized.profileId,
        previousStatus: finalized.record.previousStatus,
        recoveredStatus: finalized.record.recoveredStatus,
        sourcesQueried: finalized.record.sourcesQueried,
        sourcesSucceeded: finalized.record.sourcesSucceeded,
        sourcesFailed: finalized.record.sourcesFailed,
        interrupted: finalized.record.interrupted,
      },
    });
  } catch {
    // Non-fatal: finalization already committed
  }

  return finalized.record;
}

/** At most this many listings are read again per run: the backfill is CPU only, and bounded. */
const OCCUPATION_BACKFILL_LIMIT = 500;

/**
 * Listings stored before the occupation columns existed, or read under an
 * older taxonomy version, read again by code (ADR 1083). No AI, no request.
 * Returns how many were updated.
 */
export async function readListingOccupations(limit = OCCUPATION_BACKFILL_LIMIT): Promise<number> {
  const rows = await prisma.discoverListing.findMany({
    where: { OR: [{ taxonomyVersion: null }, { taxonomyVersion: { lt: TAXONOMY.version } }] },
    select: { id: true, title: true, department: true, descriptionText: true, employmentType: true },
    orderBy: { id: 'asc' },
    take: limit,
  });
  for (const row of rows) {
    await prisma.discoverListing.update({ where: { id: row.id }, data: occupationColumns(row) });
  }
  return rows.length;
}
