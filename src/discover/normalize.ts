/*
 * Deterministic normalization of a DiscoveredJobCandidate into a canonical
 * NormalizedDiscoveryCandidate with field provenance, HTML sanitization,
 * employer key, SHA-256 content hash, and 64-bit SimHash fingerprint.
 *
 * Pure — no DB, no HTTP, no AI.
 */

import { createHash } from 'node:crypto';
import type { AtsType } from '../generated/prisma/client';
import { cleanEmployer, employerKey } from '../employer';
import { simhash64 } from '../fingerprint';
import { stripHtml } from '../http';
import { normalizePlace } from '../countries';
import type { WorkplaceCode } from '../location';
import { clipText, storableText } from '../text-utils';
import {
  resolveDiscoveryLocation,
  type LocationConfidence,
} from './location-primary';
import { normalizeTitleText } from './titles';

export type FieldConfidence = 'source_structured' | 'parsed' | 'unknown';

export interface DiscoveredJobCandidate {
  companyId: number;
  companyName: string;
  atsType: AtsType;
  boardToken: string;
  externalId: string;
  title: string;
  /** Employer name if an aggregator/multi-employer board specifies one; otherwise companyName is used. */
  employer?: string | null;
  primaryLocation: string;
  secondaryLocations?: readonly string[];
  rawLocation: string;
  structuredCountries?: readonly string[];
  structuredCity?: string | null;
  workplace?: WorkplaceCode;
  department?: string | null;
  employmentType?: string | null;
  seniority?: string | null;
  descriptionHtmlOrText: string;
  url: string;
  applyUrl?: string | null;
  postedAt: Date | null;
  postedAtKnown: boolean;
  sourceUpdatedAt?: Date | null;
  fetchedAt?: Date;
}

export interface NormalizedDiscoveryCandidate {
  companyId: number;
  companyName: string;
  atsType: AtsType;
  boardToken: string;
  externalId: string;
  title: string;
  normalizedTitle: string;
  employerName: string;
  employerKey: string | null;
  primaryLocation: string;
  rawLocation: string;
  normalizedLocation: string;
  city: string | null;
  countries: string[];
  regions: string[];
  workplace: WorkplaceCode;
  locationConfidence: LocationConfidence;
  department: string | null;
  normalizedDepartment: string | null;
  employmentType: string | null;
  seniority: string | null;
  descriptionText: string;
  contentHash: string;
  descriptionSimhash: bigint | null;
  url: string;
  applyUrl: string | null;
  postedAt: Date | null;
  postedAtKnown: boolean;
  sourceUpdatedAt: Date | null;
  fetchedAt: Date;
  provenance: {
    location: LocationConfidence;
    workplace: FieldConfidence;
    postedAt: FieldConfidence;
    seniority: FieldConfidence;
    employmentType: FieldConfidence;
  };
}

const MAX_DESCRIPTION_CHARS = 30_000;

function sanitizeDiscoveryDescription(raw: string): string {
  if (!raw) return '';
  const looksLikeHtml = /<[a-z!/][^>]*>|&(?:amp|lt|gt|quot|nbsp|#\d+|#x[0-9a-f]+);/i.test(raw);
  const text = looksLikeHtml ? stripHtml(raw) : raw.replace(/\s+/g, ' ').trim();
  return clipText(storableText(text), MAX_DESCRIPTION_CHARS);
}

function computeDiscoveryContentHash(parts: {
  title: string;
  location: string;
  department: string | null;
  descriptionText: string;
}): string {
  return createHash('sha256')
    .update(parts.title)
    .update('\0')
    .update(parts.location)
    .update('\0')
    .update(parts.department ?? '')
    .update('\0')
    .update(parts.descriptionText)
    .digest('hex')
    .slice(0, 32);
}

/**
 * Normalize a raw candidate from an adapter into a canonical discovery record.
 * Never fabricates missing optional fields (`seniority`, `employmentType`, `postedAt`).
 */
export function normalizeDiscoveryCandidate(
  candidate: DiscoveredJobCandidate,
): NormalizedDiscoveryCandidate {
  const title = storableText(candidate.title.replace(/\s+/g, ' ').trim());
  const normalizedTitle = normalizeTitleText(title, false);

  const employerName =
    cleanEmployer(candidate.employer) ??
    cleanEmployer(candidate.companyName) ??
    candidate.companyName.trim();
  const empKey = employerKey(employerName);

  const resolvedLoc = resolveDiscoveryLocation({
    primaryLocation: candidate.primaryLocation,
    secondaryLocations: candidate.secondaryLocations,
    rawLocation: candidate.rawLocation,
    structuredCountries: candidate.structuredCountries,
    structuredCity: candidate.structuredCity,
    workplace: candidate.workplace,
  });

  const primaryLocation = storableText(
    resolvedLoc.primaryText || candidate.primaryLocation.trim() || candidate.rawLocation.trim(),
  );
  const rawLocation = storableText(
    candidate.rawLocation.trim() || candidate.primaryLocation.trim(),
  );
  const normalizedLocation = normalizePlace(resolvedLoc.city ?? primaryLocation);

  const department = candidate.department ? storableText(candidate.department.replace(/\s+/g, ' ').trim()) || null : null;
  const normalizedDepartment = department ? normalizeTitleText(department, false) || null : null;

  const employmentType = candidate.employmentType
    ? storableText(candidate.employmentType.replace(/\s+/g, ' ').trim()) || null
    : null;
  const seniority = candidate.seniority
    ? storableText(candidate.seniority.replace(/\s+/g, ' ').trim()) || null
    : null;

  const descriptionText = sanitizeDiscoveryDescription(candidate.descriptionHtmlOrText);
  const contentHash = computeDiscoveryContentHash({
    title,
    location: rawLocation,
    department,
    descriptionText,
  });
  const descriptionSimhash = simhash64(descriptionText);

  const validPostedAt =
    candidate.postedAtKnown &&
    candidate.postedAt instanceof Date &&
    !Number.isNaN(candidate.postedAt.getTime())
      ? candidate.postedAt
      : null;

  const validSourceUpdatedAt =
    candidate.sourceUpdatedAt instanceof Date &&
    !Number.isNaN(candidate.sourceUpdatedAt.getTime())
      ? candidate.sourceUpdatedAt
      : null;

  const fetchedAt =
    candidate.fetchedAt instanceof Date && !Number.isNaN(candidate.fetchedAt.getTime())
      ? candidate.fetchedAt
      : new Date();

  const workplaceConfidence: FieldConfidence =
    candidate.workplace && candidate.workplace !== 'UNKNOWN'
      ? 'source_structured'
      : resolvedLoc.workplace !== 'UNKNOWN'
        ? 'parsed'
        : 'unknown';

  return {
    companyId: candidate.companyId,
    companyName: candidate.companyName,
    atsType: candidate.atsType,
    boardToken: candidate.boardToken,
    externalId: candidate.externalId.trim(),
    title,
    normalizedTitle,
    employerName,
    employerKey: empKey,
    primaryLocation,
    rawLocation,
    normalizedLocation,
    city: resolvedLoc.city,
    countries: resolvedLoc.countries,
    regions: resolvedLoc.regions,
    workplace: resolvedLoc.workplace,
    locationConfidence: resolvedLoc.confidence,
    department,
    normalizedDepartment,
    employmentType,
    seniority,
    descriptionText,
    contentHash,
    descriptionSimhash,
    url: candidate.url.trim(),
    applyUrl: candidate.applyUrl?.trim() || null,
    postedAt: validPostedAt,
    postedAtKnown: validPostedAt !== null,
    sourceUpdatedAt: validSourceUpdatedAt,
    fetchedAt,
    provenance: {
      location: resolvedLoc.confidence,
      workplace: workplaceConfidence,
      postedAt: validPostedAt !== null ? 'source_structured' : 'unknown',
      seniority: seniority !== null ? 'source_structured' : 'unknown',
      employmentType: employmentType !== null ? 'source_structured' : 'unknown',
    },
  };
}
