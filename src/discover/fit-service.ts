/*
 * Bounded persistence service for deterministic Job Discovery Fit scoring (P1a).
 *
 * Guarantees:
 * - Zero LLM calls.
 * - Zero Career Master writes.
 * - Zero external ATS transfer of Career Master data.
 * - Fingerprint-backed caching on DiscoverResult to skip unchanged recomputation.
 * - Non-fatal error isolation so scoring failures never break discovery or Save.
 */

import type { Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { loadLinkableClaims } from '../fit/store';
import {
  computeDiscoverFitFingerprint,
  fitVersionFor,
  evaluateDiscoverFit,
  type FitCareerItemInput,
  type FitListingInput,
  type FitProfileInput,
} from './fit';

export interface ScoreDiscoverResultsOptions {
  listingIds?: readonly number[];
  limit?: number;
  now?: Date;
}

export interface ScoreDiscoverResultsSummary {
  scored: number;
  reused: number;
  failed: number;
}

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export function parseMetricStrings(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') {
        out.push(item);
      } else if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        const parts = [record.label, record.value, record.unit]
          .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
          .map(String);
        if (parts.length > 0) out.push(parts.join(' '));
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function scoreDiscoverResultsForProfile(
  profileId: number,
  options: ScoreDiscoverResultsOptions = {},
): Promise<ScoreDiscoverResultsSummary> {
  const summary: ScoreDiscoverResultsSummary = { scored: 0, reused: 0, failed: 0 };
  if (!Number.isInteger(profileId) || profileId <= 0) return summary;

  const limit = Math.min(Math.max(options.limit ?? 25, 1), 200);
  const now = options.now ?? new Date();

  try {
    const profile = await prisma.discoverProfile.findUnique({ where: { id: profileId } });
    if (!profile) return summary;

    const [careerRows, claims] = await Promise.all([
      profile.careerSourceId != null
        ? prisma.careerItem.findMany({
            where: { sourceId: profile.careerSourceId },
            orderBy: { id: 'asc' },
          })
        : Promise.resolve([]),
      loadLinkableClaims(),
    ]);

    const careerInputs: FitCareerItemInput[] = careerRows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      evidenceLevel: row.evidenceLevel,
      employer: row.employer,
      role: row.role,
      skills: parseJsonStringArray(row.skills),
      metrics: parseMetricStrings(row.metrics),
      text: row.text,
    }));

    const profileInput: FitProfileInput = {
      id: profile.id,
      countries: profile.countries,
      regions: profile.regions,
      cities: profile.cities,
      workplace: profile.workplace,
      includedTitles: profile.includedTitles,
      excludedTerms: profile.excludedTerms,
      seniority: profile.seniority,
      careerSourceId: profile.careerSourceId,
      occupationIds: profile.occupationIds,
      experienceYears: profile.experienceYears,
      hasDegree: profile.hasDegree,
      licenses: profile.licenses,
    };
    const fitVersion = fitVersionFor(profileInput);

    const listingIds = options.listingIds?.filter((id) => Number.isInteger(id) && id > 0);
    if (options.listingIds && (!listingIds || listingIds.length === 0)) {
      return summary;
    }

    const where: Prisma.DiscoverResultWhereInput = {
      profileId: profile.id,
      ...(listingIds && listingIds.length > 0
        ? { listingId: { in: [...listingIds] } }
        : { state: { in: ['NEW', 'SEEN', 'SAVED'] }, listing: { lifecycle: 'active' } }),
    };

    const results = await prisma.discoverResult.findMany({
      where,
      take: limit,
      orderBy: [{ lastMatchedAt: 'desc' }, { id: 'desc' }],
      include: { listing: true },
    });

    for (const row of results) {
      try {
        const listingInput: FitListingInput = {
          id: row.listing.id,
          title: row.listing.title,
          normalizedTitle: row.listing.normalizedTitle,
          seniority: row.listing.seniority,
          primaryLocation: row.listing.primaryLocation,
          countries: row.listing.countries,
          regions: row.listing.regions,
          city: row.listing.city,
          workplace: row.listing.workplace,
          locationConfidence: row.listing.locationConfidence,
          department: row.listing.department,
          descriptionText: row.listing.descriptionText,
          contentHash: row.listing.contentHash,
        };

        const fingerprint = computeDiscoverFitFingerprint({
          version: fitVersion,
          profile: profileInput,
          listing: listingInput,
          careerItems: careerInputs,
          claims,
        });

        if (
          row.fitFingerprint === fingerprint &&
          row.fitScore !== null &&
          row.fitBand !== null &&
          row.fitConfidence !== null &&
          row.fitBreakdown !== null
        ) {
          summary.reused += 1;
          continue;
        }

        const evaluation = evaluateDiscoverFit({
          version: fitVersion,
          profile: profileInput,
          listing: listingInput,
          careerItems: careerInputs,
          claims,
        });

        await prisma.discoverResult.update({
          where: { id: row.id },
          data: {
            fitScore: evaluation.score,
            fitBand: evaluation.band,
            fitConfidence: evaluation.confidence,
            fitBreakdown: evaluation.breakdown as Prisma.InputJsonValue,
            fitFingerprint: evaluation.fingerprint,
            fitComputedAt: now,
          },
        });
        summary.scored += 1;
      } catch {
        summary.failed += 1;
      }
    }

    return summary;
  } catch {
    summary.failed += 1;
    return summary;
  }
}
