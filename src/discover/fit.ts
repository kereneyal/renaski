/*
 * Deterministic, explainable Fit scoring for Job Discovery (P1a).
 *
 * Pure module — zero DB, zero HTTP, zero LLM calls.
 *
 * Components (total max 100):
 * - titleRole: 25
 * - seniorityLeadership: 20
 * - skillsDomain: 25
 * - evidenceBacking: 15
 * - locationWorkLanguage: 15
 *
 * Evidence integrity:
 * - Only `CareerItem` rows where `usableAsResumeFact(item) === true`
 *   (`status === 'confirmed' && (evidenceLevel === 'verified' || evidenceLevel === 'user_confirmed')`)
 *   and verified `LinkableClaim` rows may be cited as achieved evidence.
 * - Draft, gap, target_kpi, strategy_proposal, and rejected items are never
 *   treated as achieved facts.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { usableAsResumeFact, type EvidenceLevel, type ItemKind, type ItemStatus } from '../career/model';
import { titleHasKeyword } from '../filter';
import type { LinkableClaim } from '../fit/claim-links';
import { isOccupationProfile, occupationParts } from './occupation-fit';
import { matchTitle } from './titles';

export const DISCOVER_FIT_VERSION = 'p1a-v1';
/** A profile that names occupations is scored by them (ADR 1083); its rows carry this version. */
export const DISCOVER_FIT_OCCUPATION_VERSION = 'p1b-occupation-v1';

/** Profiles that name no occupation keep the version, and so the stored scores, they had. */
export function fitVersionFor(profile: { occupationIds?: readonly string[] }): string {
  return isOccupationProfile(profile) ? DISCOVER_FIT_OCCUPATION_VERSION : DISCOVER_FIT_VERSION;
}

export const FIT_BANDS = ['strong', 'good', 'partial', 'weak', 'insufficient_evidence'] as const;
export type DiscoverFitBand = (typeof FIT_BANDS)[number];

const FIT_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type DiscoverFitConfidence = (typeof FIT_CONFIDENCES)[number];

export const COMPONENT_MAX = {
  titleRole: 25,
  seniorityLeadership: 20,
  skillsDomain: 25,
  evidenceBacking: 15,
  locationWorkLanguage: 15,
} as const;

export const DiscoverFitBreakdownSchema = z.object({
  version: z.string().min(1),
  /** `occupation`: the first two parts are Occupation and Requirements. Absent on rows stored before ADR 1083. */
  model: z.enum(['career', 'occupation']).optional(),
  components: z.object({
    titleRole: z.object({ score: z.number().int().min(0).max(25), max: z.literal(25) }),
    seniorityLeadership: z.object({ score: z.number().int().min(0).max(20), max: z.literal(20) }),
    skillsDomain: z.object({ score: z.number().int().min(0).max(25), max: z.literal(25) }),
    evidenceBacking: z.object({ score: z.number().int().min(0).max(15), max: z.literal(15) }),
    locationWorkLanguage: z.object({ score: z.number().int().min(0).max(15), max: z.literal(15) }),
  }),
  positiveReasons: z.array(z.string()),
  gapReasons: z.array(z.string()),
  unknownReasons: z.array(z.string()),
  hardConstraintCodes: z.array(z.string()),
  evidenceRefs: z.object({
    careerItemIds: z.array(z.number().int()),
    claimIds: z.array(z.number().int()),
    matchedSkills: z.array(z.string()),
    matchedDomains: z.array(z.string()),
  }),
  completeness: z.object({
    hasDescription: z.boolean(),
    careerItemsEligible: z.number().int().min(0),
    claimsEligible: z.number().int().min(0),
    knownWeight: z.number().int().min(0).max(100),
  }),
});

export type DiscoverFitBreakdown = z.infer<typeof DiscoverFitBreakdownSchema>;

export interface FitCareerItemInput {
  id: number;
  kind: ItemKind | string;
  status: ItemStatus | string;
  evidenceLevel: EvidenceLevel | string;
  employer: string | null;
  role: string | null;
  skills: readonly string[];
  metrics: readonly string[];
  text: string;
}

export interface FitProfileInput {
  id: number;
  countries: readonly string[];
  regions: readonly string[];
  cities: readonly string[];
  workplace: readonly string[];
  includedTitles: readonly string[];
  excludedTerms: readonly string[];
  seniority: readonly string[];
  careerSourceId: number | null;
  /** ADR 1083; absent or empty = the title-based profile. */
  occupationIds?: readonly string[];
  experienceYears?: number | null;
  hasDegree?: boolean | null;
  licenses?: readonly string[];
}

export interface FitListingInput {
  id: number;
  title: string;
  normalizedTitle: string;
  seniority: string | null;
  primaryLocation: string;
  countries: readonly string[];
  regions: readonly string[];
  city: string | null;
  workplace: string;
  locationConfidence: string;
  department: string | null;
  descriptionText: string;
  contentHash: string;
}

export interface DiscoverFitEvaluation {
  score: number;
  band: DiscoverFitBand;
  confidence: DiscoverFitConfidence;
  breakdown: DiscoverFitBreakdown;
  fingerprint: string;
}

const DOMAIN_KEYWORDS: Record<string, readonly string[]> = {
  fintech: ['fintech', 'financial technology', 'banking', 'lending', 'insurtech', 'wealth'],
  payments: ['payments', 'payment', 'checkout', 'billing', 'acquiring', 'settlement', 'psp', 'card'],
  trading: ['trading', 'capital markets', 'brokerage', 'crypto', 'blockchain', 'exchange', 'liquidity'],
  saas: ['saas', 'b2b', 'enterprise', 'cloud', 'platform', 'self-serve', 'plg'],
  ai: ['ai', 'artificial intelligence', 'machine learning', 'ml', 'llm', 'generative ai', 'agentic'],
  cybersecurity: ['cybersecurity', 'security', 'cloud security', 'appsec', 'zero trust', 'iam', 'soc', 'threat'],
};

const LEADERSHIP_KEYWORDS = [
  'vp', 'vice president', 'head of', 'director', 'chief product', 'cpo',
  'lead', 'principal', 'staff', 'group product', 'manage a team', 'direct reports',
  'leadership', 'roadmap', 'executive', 'stakeholders', 'p&l',
  'סמנכ', 'ניהול צוות', 'ראש תחום', 'מנהל בכיר',
];

const NON_EN_HE_LANGUAGE_CONSTRAINTS = [
  'fluent german', 'native german', 'fluent french', 'native french',
  'fluent spanish', 'native spanish', 'fluent japanese', 'native mandarin',
  'fluent arabic', 'fluent dutch', 'fluent italian', 'fluent polish',
];

const HE_TO_EN_ROLE_TOKENS: Array<[RegExp, string[]]> = [
  [/מנהל(?:ת)?\s*מוצר/i, ['product', 'manager']],
  [/ראש\s*תחום\s*מוצר|מנהל(?:ת)?\s*תחום\s*מוצר/i, ['head', 'product']],
  [/סמנכ["״]?ל\s*מוצר/i, ['vp', 'product']],
  [/דירקטור\s*מוצר/i, ['director', 'product']],
];

function extractSeniorityRank(text: string): number | null {
  const lower = text.toLowerCase();
  if (/\b(cpo|chief product officer|vp|vice president)\b|סמנכ["״]?ל/i.test(lower)) return 5;
  if (/\b(head of|director)\b|ראש\s*תחום|דירקטור/i.test(lower)) return 4;
  if (/\b(principal|staff|group product)\b/i.test(lower)) return 3;
  if (/\b(senior|sr\.?|lead)\b|בכיר/i.test(lower)) return 2;
  if (/\b(associate|junior|jr\.?|intern|entry)\b/i.test(lower)) return 0;
  if (/\b(product manager|pm|product owner)\b|מנהל(?:ת)?\s*מוצר/i.test(lower)) return 1;
  return null;
}

function normalizedTokens(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u0590-\u05ff]+/)
    .filter((t) => t.length >= 3);
  for (const [re, mapped] of HE_TO_EN_ROLE_TOKENS) {
    if (re.test(text)) tokens.push(...mapped);
  }
  return [...new Set(tokens)];
}

/** Without a Career Master, an occupation profile's skills and evidence parts sit at half: they say nothing either way. */
const OCCUPATION_NEUTRAL_SKILLS = 12;
const OCCUPATION_NEUTRAL_EVIDENCE = 8;

const NON_FACT_KINDS = new Set<string>(['gap', 'target_kpi', 'strategy_proposal']);

export function filterEligibleCareerItems(
  items: readonly FitCareerItemInput[],
): FitCareerItemInput[] {
  return items.filter(
    (item) =>
      !NON_FACT_KINDS.has(item.kind) &&
      usableAsResumeFact({
        status: item.status as ItemStatus,
        evidenceLevel: item.evidenceLevel as EvidenceLevel,
      }),
  );
}

function seekerOf(p: FitProfileInput) {
  return {
    occupationIds: [...(p.occupationIds ?? [])].sort(),
    experienceYears: p.experienceYears ?? null,
    hasDegree: p.hasDegree ?? null,
    licenses: [...(p.licenses ?? [])].sort(),
  };
}

/**
 * Build a deterministic, versioned SHA-256 fingerprint covering:
 * 1. scoring algorithm version
 * 2. profile preferences & careerSourceId
 * 3. listing contentHash + normalized title/seniority/location/workplace
 * 4. canonical sorted digest of all eligible Career Master items and verified claims
 */
export function computeDiscoverFitFingerprint(input: {
  version?: string;
  profile: FitProfileInput;
  listing: FitListingInput;
  careerItems: readonly FitCareerItemInput[];
  claims: readonly LinkableClaim[];
}): string {
  const version = input.version ?? fitVersionFor(input.profile);
  const eligibleItems = filterEligibleCareerItems(input.careerItems)
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      status: item.status,
      evidenceLevel: item.evidenceLevel,
      employer: item.employer ?? null,
      role: item.role ?? null,
      skills: [...item.skills].map((s) => s.trim().toLowerCase()).sort(),
      metrics: [...item.metrics].map((m) => m.trim()).sort(),
      text: item.text.trim(),
    }))
    .sort((a, b) => a.id - b.id);

  const sortedClaims = [...input.claims]
    .map((c) => ({
      id: c.id,
      type: c.type,
      role: c.role ?? null,
      employer: c.employer ?? null,
      skills: [...c.skills].map((s) => s.trim().toLowerCase()).sort(),
      canonicalText: c.canonicalText.trim(),
    }))
    .sort((a, b) => a.id - b.id);

  const canonical = {
    version,
    profile: {
      id: input.profile.id,
      countries: [...input.profile.countries].sort(),
      regions: [...input.profile.regions].sort(),
      cities: [...input.profile.cities].sort(),
      workplace: [...input.profile.workplace].sort(),
      includedTitles: [...input.profile.includedTitles].sort(),
      excludedTerms: [...input.profile.excludedTerms].sort(),
      seniority: [...input.profile.seniority].sort(),
      careerSourceId: input.profile.careerSourceId,
      // Only an occupation profile adds its seeker facts, so every older fingerprint stays as it was.
      ...(isOccupationProfile(input.profile) ? { seeker: seekerOf(input.profile) } : {}),
    },
    listing: {
      id: input.listing.id,
      contentHash: input.listing.contentHash,
      normalizedTitle: input.listing.normalizedTitle,
      seniority: input.listing.seniority,
      primaryLocation: input.listing.primaryLocation,
      countries: [...input.listing.countries].sort(),
      regions: [...input.listing.regions].sort(),
      city: input.listing.city,
      workplace: input.listing.workplace,
      department: input.listing.department,
    },
    evidence: {
      careerItems: eligibleItems,
      claims: sortedClaims,
    },
  };

  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Pure deterministic Fit scoring evaluation for one (DiscoverProfile, DiscoverListing) pair.
 */
export function evaluateDiscoverFit(input: {
  version?: string;
  profile: FitProfileInput;
  listing: FitListingInput;
  careerItems: readonly FitCareerItemInput[];
  claims: readonly LinkableClaim[];
}): DiscoverFitEvaluation {
  const version = input.version ?? fitVersionFor(input.profile);
  const occupation = isOccupationProfile(input.profile)
    ? occupationParts(input.listing, seekerOf(input.profile))
    : null;
  const eligibleItems = filterEligibleCareerItems(input.careerItems);
  const claims = input.claims;
  const hasEvidence = eligibleItems.length + claims.length > 0;
  const desc = input.listing.descriptionText.trim();
  const hasDescription = desc.length >= 80;
  const fullTextLower = `${input.listing.title} ${desc}`.toLowerCase();

  const positiveReasons: string[] = [];
  const gapReasons: string[] = [];
  const unknownReasons: string[] = [];
  const hardConstraintCodes: string[] = [];
  const citedItemIds = new Set<number>();
  const citedClaimIds = new Set<number>();
  const matchedSkills = new Set<string>();
  const matchedDomains = new Set<string>();

  let knownWeight = 0;

  // 1. Title & Role Alignment (max 25)
  let titleScore = 0;
  const titleMatch = matchTitle(input.listing.title, {
    includedTitles: input.profile.includedTitles,
    excludedTerms: input.profile.excludedTerms,
  });
  const listingTitleTokens = new Set(normalizedTokens(input.listing.title));
  const roleItems = eligibleItems.filter((i) => i.kind === 'role' && i.role);
  const roleOverlapItems = roleItems.filter((i) =>
    normalizedTokens(i.role!).some((t) => listingTitleTokens.has(t)),
  );
  const roleOverlapClaims = claims.filter(
    (c) => c.role && normalizedTokens(c.role).some((t) => listingTitleTokens.has(t)),
  );
  for (const r of roleOverlapItems) citedItemIds.add(r.id);
  for (const c of roleOverlapClaims) citedClaimIds.add(c.id);

  if (occupation) {
    // ADR 1083: the occupation decides this part, never a product title.
    titleScore = occupation.occupation;
    knownWeight += occupation.knownWeight;
    positiveReasons.push(...occupation.positive);
    gapReasons.push(...occupation.gap);
    unknownReasons.push(...occupation.unknown);
    hardConstraintCodes.push(...occupation.hard);
  } else if (input.listing.title.trim().length > 0) {
    knownWeight += COMPONENT_MAX.titleRole;
    if (titleMatch.accepted) {
      titleScore += 18;
      positiveReasons.push('reason.title_exact');
    }
    if (roleOverlapItems.length > 0 || roleOverlapClaims.length > 0) {
      titleScore += titleMatch.accepted ? 7 : 12;
      positiveReasons.push('reason.role_history_match');
    } else if (!titleMatch.accepted) {
      gapReasons.push('gap.title_mismatch');
    }
  } else {
    unknownReasons.push('unknown.title_missing');
  }
  titleScore = Math.min(COMPONENT_MAX.titleRole, titleScore);

  // 2. Seniority & Leadership Scope (max 20)
  let seniorityScore = 0;
  const postingRank = extractSeniorityRank(
    `${input.listing.title} ${input.listing.seniority ?? ''}`,
  );
  const candidateRanks = [
    ...eligibleItems.map((i) => extractSeniorityRank(`${i.role ?? ''} ${i.text}`)),
    ...claims.map((c) => extractSeniorityRank(`${c.role ?? ''} ${c.canonicalText}`)),
  ].filter((r): r is number => r !== null);
  const maxCandidateRank = candidateRanks.length > 0 ? Math.max(...candidateRanks) : null;

  if (occupation) {
    // Requirements (experience, degree, licence) stand where product seniority stood.
    seniorityScore = occupation.requirements;
  } else if (postingRank === null) {
    seniorityScore = 10;
    unknownReasons.push('unknown.seniority_unspecified');
  } else if (maxCandidateRank === null) {
    seniorityScore = 10;
    unknownReasons.push('unknown.no_career_master');
  } else {
    knownWeight += COMPONENT_MAX.seniorityLeadership;
    const diff = Math.abs(postingRank - maxCandidateRank);
    const postingLeadership = LEADERSHIP_KEYWORDS.some((kw) => fullTextLower.includes(kw));
    const candidateLeadership = eligibleItems.some((i) =>
      LEADERSHIP_KEYWORDS.some((kw) => `${i.role ?? ''} ${i.text}`.toLowerCase().includes(kw)),
    );
    if (diff === 0) {
      seniorityScore = postingLeadership && candidateLeadership ? 20 : 18;
      positiveReasons.push(
        postingLeadership && candidateLeadership ? 'reason.leadership_match' : 'reason.seniority_match',
      );
    } else if (diff === 1) {
      seniorityScore = 14;
      positiveReasons.push('reason.seniority_near');
    } else {
      seniorityScore = 4;
      gapReasons.push('gap.seniority_mismatch');
    }
  }

  // 3. Skills & Domain Fit (max 25)
  let skillsDomainScore = 0;
  if (!hasDescription) {
    skillsDomainScore = 10;
    unknownReasons.push('unknown.description_missing');
  } else if (!hasEvidence) {
    // An occupation profile does not need a Career Master: its absence is neutral, not a shortfall.
    skillsDomainScore = occupation ? OCCUPATION_NEUTRAL_SKILLS : 8;
    unknownReasons.push('unknown.no_career_master');
  } else {
    knownWeight += COMPONENT_MAX.skillsDomain;
    for (const item of eligibleItems) {
      for (const skill of item.skills) {
        const trimmed = skill.trim();
        if (trimmed && titleHasKeyword(fullTextLower, trimmed)) {
          matchedSkills.add(trimmed);
          citedItemIds.add(item.id);
        }
      }
    }
    for (const claim of claims) {
      for (const skill of claim.skills) {
        const trimmed = skill.trim();
        if (trimmed && titleHasKeyword(fullTextLower, trimmed)) {
          matchedSkills.add(trimmed);
          citedClaimIds.add(claim.id);
        }
      }
    }

    for (const [domain, keywords] of Object.entries(DOMAIN_KEYWORDS)) {
      const inPosting = keywords.some((kw) => titleHasKeyword(fullTextLower, kw));
      if (!inPosting) continue;
      const itemHit = eligibleItems.filter((i) =>
        keywords.some((kw) => titleHasKeyword(`${i.role ?? ''} ${i.text} ${i.skills.join(' ')}`.toLowerCase(), kw)),
      );
      const claimHit = claims.filter((c) =>
        keywords.some((kw) => titleHasKeyword(`${c.role ?? ''} ${c.canonicalText} ${c.skills.join(' ')}`.toLowerCase(), kw)),
      );
      if (itemHit.length > 0 || claimHit.length > 0) {
        matchedDomains.add(domain);
        for (const i of itemHit) citedItemIds.add(i.id);
        for (const c of claimHit) citedClaimIds.add(c.id);
      }
    }

    const skillPts = Math.min(15, matchedSkills.size * 5);
    const domainPts = Math.min(10, matchedDomains.size * 5);
    skillsDomainScore = skillPts + domainPts;
    if (matchedSkills.size > 0) positiveReasons.push('reason.skills_match');
    if (matchedDomains.size > 0) positiveReasons.push('reason.domain_match');
    if (matchedSkills.size === 0 && matchedDomains.size === 0) {
      gapReasons.push('gap.skills_missing');
    }
  }

  // 4. Achievement / Evidence Backing (max 15)
  let evidenceScore = 0;
  if (!hasEvidence) {
    evidenceScore = occupation ? OCCUPATION_NEUTRAL_EVIDENCE : 0;
    if (!unknownReasons.includes('unknown.no_career_master')) {
      unknownReasons.push('unknown.no_career_master');
    }
  } else {
    knownWeight += COMPONENT_MAX.evidenceBacking;
    const totalCitations = citedItemIds.size + citedClaimIds.size;
    if (totalCitations >= 3) {
      evidenceScore = 15;
      positiveReasons.push('reason.evidence_backed');
    } else if (totalCitations === 2) {
      evidenceScore = 11;
      positiveReasons.push('reason.evidence_backed');
    } else if (totalCitations === 1) {
      evidenceScore = 7;
      positiveReasons.push('reason.evidence_backed');
    } else {
      evidenceScore = 0;
      gapReasons.push('gap.no_confirmed_evidence');
    }
  }

  // 5. Location, Work Mode & Language (max 15)
  let locScore = 0;
  let locKnown = 0;
  // Location (0..8)
  if (input.profile.countries.length === 0) {
    locScore += 8;
    locKnown += 8;
  } else if (input.listing.locationConfidence === 'unknown' || input.listing.countries.length === 0) {
    locScore += 4;
    unknownReasons.push('unknown.location_unknown');
  } else {
    locKnown += 8;
    const targetSet = new Set(input.profile.countries.map((c) => c.toUpperCase()));
    const matchesCountry = input.listing.countries.some((c) => targetSet.has(c.toUpperCase()));
    if (matchesCountry) {
      locScore += 8;
      positiveReasons.push('reason.location_match');
    } else {
      hardConstraintCodes.push('constraint.location_mismatch');
      gapReasons.push('gap.location_mismatch');
    }
  }
  // Work mode (0..4)
  if (input.profile.workplace.length === 0) {
    locScore += 4;
    locKnown += 4;
  } else if (input.listing.workplace === 'UNKNOWN') {
    locScore += 2;
    unknownReasons.push('unknown.workmode_unspecified');
  } else {
    locKnown += 4;
    if (input.profile.workplace.includes(input.listing.workplace)) {
      locScore += 4;
      positiveReasons.push('reason.workplace_match');
    } else {
      hardConstraintCodes.push('constraint.workplace_mismatch');
      gapReasons.push('gap.workplace_mismatch');
    }
  }
  // Language (0..3)
  locKnown += 3;
  const hasForeignLangReq = NON_EN_HE_LANGUAGE_CONSTRAINTS.some((kw) => fullTextLower.includes(kw));
  if (hasForeignLangReq) {
    hardConstraintCodes.push('constraint.language_mismatch');
    gapReasons.push('gap.language_mismatch');
  } else {
    locScore += 3;
  }
  knownWeight += locKnown;

  const totalScore = Math.max(
    0,
    Math.min(100, titleScore + seniorityScore + skillsDomainScore + evidenceScore + locScore),
  );

  let confidence: DiscoverFitConfidence;
  if (occupation) {
    confidence = !hasDescription || knownWeight < 45 ? 'low' : knownWeight < 75 ? 'medium' : 'high';
  } else if (!hasDescription || !hasEvidence || knownWeight < 60) {
    confidence = 'low';
  } else if (knownWeight < 85) {
    confidence = 'medium';
  } else {
    confidence = 'high';
  }

  let band: DiscoverFitBand;
  const insufficient = occupation
    ? !occupation.classified && !hasDescription
    : !hasEvidence || (!hasDescription && knownWeight < 55);
  if (insufficient) {
    band = 'insufficient_evidence';
  } else if (occupation?.gap.includes('gap.occupation_mismatch')) {
    // Another occupation is never more than a weak fit, however well the rest lines up.
    band = 'weak';
  } else if (hardConstraintCodes.length > 0) {
    band = totalScore >= 45 ? 'partial' : 'weak';
  } else if (totalScore >= 80) {
    band = 'strong';
  } else if (totalScore >= 65) {
    band = 'good';
  } else if (totalScore >= 45) {
    band = 'partial';
  } else {
    band = 'weak';
  }

  const breakdown: DiscoverFitBreakdown = {
    version,
    ...(occupation ? { model: 'occupation' as const } : {}),
    components: {
      titleRole: { score: titleScore, max: COMPONENT_MAX.titleRole },
      seniorityLeadership: { score: seniorityScore, max: COMPONENT_MAX.seniorityLeadership },
      skillsDomain: { score: skillsDomainScore, max: COMPONENT_MAX.skillsDomain },
      evidenceBacking: { score: evidenceScore, max: COMPONENT_MAX.evidenceBacking },
      locationWorkLanguage: { score: locScore, max: COMPONENT_MAX.locationWorkLanguage },
    },
    positiveReasons: [...new Set(positiveReasons)],
    gapReasons: [...new Set(gapReasons)],
    unknownReasons: [...new Set(unknownReasons)],
    hardConstraintCodes: [...new Set(hardConstraintCodes)],
    evidenceRefs: {
      careerItemIds: [...citedItemIds].sort((a, b) => a - b),
      claimIds: [...citedClaimIds].sort((a, b) => a - b),
      matchedSkills: [...matchedSkills].sort(),
      matchedDomains: [...matchedDomains].sort(),
    },
    completeness: {
      hasDescription,
      careerItemsEligible: eligibleItems.length,
      claimsEligible: claims.length,
      knownWeight,
    },
  };

  const fingerprint = computeDiscoverFitFingerprint({
    version,
    profile: input.profile,
    listing: input.listing,
    careerItems: eligibleItems,
    claims,
  });

  return {
    score: totalScore,
    band,
    confidence,
    breakdown,
    fingerprint,
  };
}
