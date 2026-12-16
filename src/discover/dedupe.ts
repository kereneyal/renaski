/*
 * URL canonicalization and 4-stage deterministic deduplication for Job Discovery.
 *
 * 4-Stage Deduplication Policy:
 * - Stage 1: Exact `(companyId, externalId)` match on the same source board
 *   → idempotent update of existing `DiscoverSourceListing` and its `DiscoverListing`.
 * - Stage 2: Exact `canonicalUrlKey` match (`canonicalPostingId(url) ?? normalizeUrlKey(url)`)
 *   → merges onto existing `DiscoverListing`, retaining both `DiscoverSourceListing` rows,
 *   preferring direct employer ATS URLs over aggregator URLs, and keeping earliest `postedAt`.
 * - Stage 3: `(employerKey, normalizedTitle, normalizedLocationOrDepartment)` across DIFFERENT
 *   sources (`existing.companyId !== candidate.companyId`) when both carry a non-empty matching
 *   city/location or department → links new `DiscoverSourceListing` to existing `DiscoverListing`.
 *   Same-source listings with identical title/location (two distinct open requisitions on the same
 *   ATS board) are NEVER auto-merged.
 * - Stage 4: Fuzzy candidate signal — same `employerKey` + (`simhash64` Hamming distance <= 7
 *   with `titlesAgree`, or same `(employerKey, normalizedTitle)` with missing/conflicting location)
 *   → NEVER auto-merged; creates a separate `DiscoverListing` and sets `candidateDupOfId` for user
 *   inspection.
 *
 * Pure — no DB, no HTTP, no AI.
 */

import { MAX_HAMMING_DISTANCE, hamming64, titlesAgree } from '../fingerprint';
import { canonicalPostingId, withoutMailTokens } from '../posting-id';
import { normalizeUrlKey } from '../text-utils';
import { sourceFamily } from '../web/source-groups';
import type { NormalizedDiscoveryCandidate } from './normalize';

const EXTRA_TRACKING_PARAMS = new Set([
  'gh_src',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  'trk',
  'trkcampaign',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'source',
  'src',
]);

export interface CanonicalDiscoveryUrl {
  canonicalUrl: string;
  canonicalUrlKey: string | null;
}

/**
 * Canonicalize a discovery job URL while preserving functional query parameters
 * that carry job identity (`gh_jid`, `id`, `jobId`, `jid`, `position`, etc.).
 */
export function canonicalizeDiscoveryUrl(raw: string): CanonicalDiscoveryUrl {
  const trimmed = withoutMailTokens(raw.trim());
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { canonicalUrl: trimmed, canonicalUrlKey: null };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { canonicalUrl: trimmed, canonicalUrlKey: null };
  }

  parsed.hash = '';
  parsed.hostname = parsed.hostname.toLowerCase();

  for (const key of [...parsed.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (EXTRA_TRACKING_PARAMS.has(lower) || lower.startsWith('utm_')) {
      parsed.searchParams.delete(key);
    }
  }
  parsed.searchParams.sort();

  if (parsed.pathname.length > 1) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  const canonicalUrl = parsed.toString();
  const postingId = canonicalPostingId(canonicalUrl);
  const urlKey = postingId ?? normalizeUrlKey(canonicalUrl);

  return {
    canonicalUrl,
    canonicalUrlKey: urlKey,
  };
}

export interface ExistingListingForDedupe {
  id: number;
  canonicalUrl: string;
  canonicalUrlKey: string | null;
  title: string;
  normalizedTitle: string;
  employerName: string;
  employerKey: string | null;
  primaryLocation: string;
  normalizedLocation: string;
  city: string | null;
  department: string | null;
  normalizedDepartment: string | null;
  descriptionText: string;
  descriptionSimhash: bigint | null;
  postedAt: Date | null;
  postedAtKnown: boolean;
  sources: readonly {
    companyId: number;
    atsType: string;
    externalId: string;
    url: string;
  }[];
}

export type DedupeDecision =
  | {
      stage: 1;
      action: 'update_existing_source';
      listingId: number;
    }
  | {
      stage: 2;
      action: 'merge_by_canonical_url';
      listingId: number;
    }
  | {
      stage: 3;
      action: 'merge_cross_source_composite';
      listingId: number;
    }
  | {
      stage: 4;
      action: 'flag_possible_duplicate';
      candidateDupOfId: number;
    }
  | {
      stage: 0;
      action: 'create_new';
      candidateDupOfId: null;
    };

/**
 * Evaluate a normalized candidate against existing listings using the 4-stage
 * deterministic deduplication policy.
 */
export function decideDiscoveryDedupe(
  candidate: NormalizedDiscoveryCandidate,
  urlInfo: CanonicalDiscoveryUrl,
  existingListings: readonly ExistingListingForDedupe[],
): DedupeDecision {
  // Stage 1: Exact (companyId, externalId) match
  for (const listing of existingListings) {
    if (
      listing.sources.some(
        (s) => s.companyId === candidate.companyId && s.externalId === candidate.externalId,
      )
    ) {
      return { stage: 1, action: 'update_existing_source', listingId: listing.id };
    }
  }

  // Stage 2: Exact canonicalUrlKey match
  if (urlInfo.canonicalUrlKey !== null) {
    for (const listing of existingListings) {
      if (listing.canonicalUrlKey === urlInfo.canonicalUrlKey) {
        return { stage: 2, action: 'merge_by_canonical_url', listingId: listing.id };
      }
    }
  }

  // Stage 3: Cross-source (employerKey, normalizedTitle, normalizedLocationOrDepartment)
  if (candidate.employerKey !== null && candidate.normalizedTitle.length > 0) {
    for (const listing of existingListings) {
      if (listing.employerKey !== candidate.employerKey) continue;
      if (listing.normalizedTitle !== candidate.normalizedTitle) continue;

      // Never merge two distinct externalIds from the SAME source board (e.g. two separate requisitions)
      const hasSameSource = listing.sources.some((s) => s.companyId === candidate.companyId);
      if (hasSameSource) continue;

      const locationMatches =
        candidate.normalizedLocation.length > 0 &&
        listing.normalizedLocation.length > 0 &&
        candidate.normalizedLocation === listing.normalizedLocation;

      const departmentMatches =
        candidate.normalizedDepartment !== null &&
        listing.normalizedDepartment !== null &&
        candidate.normalizedDepartment === listing.normalizedDepartment &&
        // Only merge by department when locations do not conflict
        (candidate.normalizedLocation.length === 0 ||
          listing.normalizedLocation.length === 0 ||
          candidate.normalizedLocation === listing.normalizedLocation);

      if (locationMatches || departmentMatches) {
        return { stage: 3, action: 'merge_cross_source_composite', listingId: listing.id };
      }
    }
  }

  // Stage 4: Fuzzy candidate signal (never auto-merged; flagged via candidateDupOfId)
  if (candidate.employerKey !== null) {
    for (const listing of existingListings) {
      if (listing.employerKey !== candidate.employerKey) continue;

      // 4a: SimHash description match with agreeing titles
      if (
        candidate.descriptionSimhash !== null &&
        listing.descriptionSimhash !== null &&
        hamming64(candidate.descriptionSimhash, listing.descriptionSimhash) <= MAX_HAMMING_DISTANCE &&
        titlesAgree(candidate.title, listing.title)
      ) {
        return { stage: 4, action: 'flag_possible_duplicate', candidateDupOfId: listing.id };
      }

      // 4b: Same employer + normalizedTitle across different sources when location/department was missing or differed
      const hasSameSource = listing.sources.some((s) => s.companyId === candidate.companyId);
      if (!hasSameSource && listing.normalizedTitle === candidate.normalizedTitle) {
        return { stage: 4, action: 'flag_possible_duplicate', candidateDupOfId: listing.id };
      }
    }
  }

  return { stage: 0, action: 'create_new', candidateDupOfId: null };
}

/**
 * Choose which URL should be the canonical primary URL when merging two sources:
 * Direct employer ATS board URLs ('vendor') win over aggregator URLs.
 */
export function selectPreferredCanonicalUrl(
  existing: { url: string; atsType: string },
  incoming: { url: string; atsType: string },
): { canonicalUrl: string; canonicalUrlKey: string | null } {
  const existingIsVendor = sourceFamily(existing.atsType) === 'vendor';
  const incomingIsVendor = sourceFamily(incoming.atsType) === 'vendor';

  if (incomingIsVendor && !existingIsVendor) {
    return canonicalizeDiscoveryUrl(incoming.url);
  }
  return canonicalizeDiscoveryUrl(existing.url);
}

/**
 * Pick the earliest known `postedAt` timestamp when merging sources.
 */
export function selectEarliestPostedAt(
  a: { postedAt: Date | null; postedAtKnown: boolean },
  b: { postedAt: Date | null; postedAtKnown: boolean },
): { postedAt: Date | null; postedAtKnown: boolean } {
  const aValid = a.postedAtKnown && a.postedAt ? a.postedAt : null;
  const bValid = b.postedAtKnown && b.postedAt ? b.postedAt : null;
  if (aValid && bValid) {
    return {
      postedAt: aValid.getTime() <= bValid.getTime() ? aValid : bValid,
      postedAtKnown: true,
    };
  }
  if (aValid) return { postedAt: aValid, postedAtKnown: true };
  if (bValid) return { postedAt: bValid, postedAtKnown: true };
  return { postedAt: null, postedAtKnown: false };
}
