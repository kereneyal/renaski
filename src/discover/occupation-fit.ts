import { classifyOccupation } from '../occupations/classify';
import { readRequirements } from '../occupations/requirements';
import { occupationById, TAXONOMY } from '../occupations/taxonomy';
import { matchTitle } from './titles';

/*
 * The occupation half of a Discover fit (ADR 1083), for a profile that names
 * occupations. Pure: no DB, no network, no AI, so a seeker with no Career
 * Master and no AI engine gets the same answer as anyone else.
 *
 * Two parts replace the title and seniority parts of the product-shaped fit:
 * - Occupation (25): the listing names the seeker's occupation, a sibling in
 *   the same family, another one, or nothing the taxonomy knows.
 * - Requirements (20): experience 8, degree 6, licence 6, read off the
 *   listing's own words. Three states are kept apart on both sides:
 *   the listing asks / says it does not ask / says nothing, and the seeker
 *   has it / does not / did not say. Silence never costs a point, and a
 *   degree or experience costs only when the listing asks for it.
 */

const OCCUPATION_MAX = 25;
/** The requirements part is 20: these three add up to it. */
const EXPERIENCE_MAX = 8;
const DEGREE_MAX = 6;
const LICENSE_MAX = 6;

const OCCUPATION_GUESS = 15;
const OCCUPATION_FAMILY = 12;
const OCCUPATION_UNREAD = 8;
/** Where the seeker did not say, half the part: the answer may go either way. */
const UNSTATED_SHARE = 0.5;
/** A licence the listing asks for and the seeker's list leaves out: they may hold it and not have listed it. */
const LICENSE_UNLISTED = 2;
/** Too short to be shown short: the listing asks for experience and the seeker has less. */
const EXPERIENCE_SHORT = 2;

export interface SeekerFacts {
  occupationIds: readonly string[];
  /** null: not stated. */
  experienceYears: number | null;
  /** null: not stated. */
  hasDegree: boolean | null;
  /** Licence ids held; empty means none listed, which is not the same as none held. */
  licenses: readonly string[];
}

export interface OccupationListingText {
  title: string;
  department: string | null;
  descriptionText: string;
}

export interface OccupationParts {
  occupation: number;
  requirements: number;
  /** The weight of the two parts that rest on something stated on both sides. */
  knownWeight: number;
  /** The listing names an occupation the taxonomy knows. */
  classified: boolean;
  positive: string[];
  gap: string[];
  unknown: string[];
  hard: string[];
}

/** A profile scored by occupation, not by the product-shaped title and seniority parts. */
export function isOccupationProfile(p: { occupationIds?: readonly string[] }): boolean {
  return (p.occupationIds ?? []).some((id) => occupationById(id) !== undefined);
}

function familiesOf(ids: readonly string[]): Set<string> {
  return new Set(ids.map((id) => occupationById(id)?.familyId).filter((f): f is string => f !== undefined));
}

export function occupationParts(listing: OccupationListingText, seeker: SeekerFacts): OccupationParts {
  const positive: string[] = [];
  const gap: string[] = [];
  const unknown: string[] = [];
  const hard: string[] = [];
  let knownWeight = 0;

  // Occupation (25)
  const wanted = new Set(seeker.occupationIds);
  const matches = classifyOccupation({
    title: listing.title,
    department: listing.department,
    description: listing.descriptionText,
  }).matches;
  const confident = matches.filter((m) => m.confidence !== 'low');
  let occupation: number;
  if (confident.some((m) => wanted.has(m.occupationId))) {
    occupation = OCCUPATION_MAX;
    knownWeight += OCCUPATION_MAX;
    positive.push('reason.occupation_match');
  } else if (matches.some((m) => wanted.has(m.occupationId))) {
    occupation = OCCUPATION_GUESS;
    positive.push('reason.occupation_guess');
    unknown.push('unknown.occupation_guessed');
  } else if (confident.some((m) => familiesOf(seeker.occupationIds).has(m.familyId))) {
    occupation = OCCUPATION_FAMILY;
    knownWeight += OCCUPATION_MAX;
    positive.push('reason.occupation_family');
  } else if (matches.length === 0) {
    occupation = OCCUPATION_UNREAD;
    unknown.push('unknown.occupation_unclassified');
  } else {
    occupation = 0;
    knownWeight += OCCUPATION_MAX;
    gap.push('gap.occupation_mismatch');
  }

  const req = readRequirements(listing.title, listing.descriptionText);

  // Experience (8)
  let experience: number;
  if (req.experience === 'none-required') {
    experience = EXPERIENCE_MAX;
    knownWeight += EXPERIENCE_MAX;
    positive.push('reason.no_experience_needed');
  } else if (req.experience === 'unknown') {
    experience = EXPERIENCE_MAX;
    unknown.push('unknown.experience_unspecified');
  } else if (seeker.experienceYears === null) {
    experience = Math.round(EXPERIENCE_MAX * UNSTATED_SHARE);
    unknown.push('unknown.experience_unstated');
  } else {
    knownWeight += EXPERIENCE_MAX;
    const enough = req.minYears === null ? seeker.experienceYears > 0 : seeker.experienceYears >= req.minYears;
    if (enough) {
      experience = EXPERIENCE_MAX;
      positive.push('reason.experience_meets');
    } else {
      experience = EXPERIENCE_SHORT;
      gap.push('gap.experience_short');
    }
  }

  // Degree (6)
  let degree: number;
  if (req.degree === 'required') {
    if (seeker.hasDegree === null) {
      degree = Math.round(DEGREE_MAX * UNSTATED_SHARE);
      unknown.push('unknown.degree_unstated');
    } else {
      knownWeight += DEGREE_MAX;
      degree = seeker.hasDegree ? DEGREE_MAX : 0;
      (seeker.hasDegree ? positive : gap).push(seeker.hasDegree ? 'reason.degree_meets' : 'gap.degree_required');
    }
  } else if (req.degree === 'not-required') {
    degree = DEGREE_MAX;
    knownWeight += DEGREE_MAX;
    positive.push('reason.no_degree_needed');
  } else if (req.degree === 'advantage') {
    // An advantage is never a gap: the listing says it is not required.
    degree = DEGREE_MAX;
    knownWeight += DEGREE_MAX;
  } else {
    degree = DEGREE_MAX;
    unknown.push('unknown.degree_unspecified');
  }

  // Licence (6)
  let license: number;
  if (req.licenses.length === 0) {
    license = LICENSE_MAX;
  } else {
    const held = new Set(seeker.licenses);
    const missing = req.licenses.filter((l) => !held.has(l));
    if (missing.length === 0) {
      license = LICENSE_MAX;
      knownWeight += LICENSE_MAX;
      positive.push('reason.license_held');
    } else if (seeker.licenses.length === 0) {
      license = LICENSE_UNLISTED;
      gap.push('gap.license_unlisted');
    } else {
      license = 0;
      knownWeight += LICENSE_MAX;
      gap.push('gap.license_missing');
      hard.push('constraint.license_missing');
    }
  }

  return {
    occupation,
    requirements: experience + degree + license,
    knownWeight,
    classified: matches.length > 0,
    positive,
    gap,
    unknown,
    hard,
  };
}

/**
 * The titles a new occupation profile starts with: each occupation's English
 * and Hebrew names and its English synonyms, for the person to review and
 * approve like any other list (ADR 1065). A run also accepts a listing the
 * classifier reads as one of the occupations (`profileAcceptsTitle`), so the
 * Hebrew forms the list cannot spell are not lost.
 */
export function titlesForOccupations(ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const o = occupationById(id);
    if (!o) continue;
    for (const text of [o.en, o.he, ...o.synonyms.filter((s) => s.lang === 'en').map((s) => s.text)]) {
      const key = text.trim().toLowerCase();
      if (key.length > 0 && !seen.has(key)) {
        seen.add(key);
        out.push(text.trim());
      }
    }
  }
  return out;
}

/** The title alone, read with confidence, names one of the profile's occupations. */
function acceptsByOccupation(title: string, occupationIds: readonly string[]): boolean {
  if (occupationIds.length === 0) return false;
  const wanted = new Set(occupationIds);
  return classifyOccupation({ title }).matches.some((m) => m.confidence !== 'low' && wanted.has(m.occupationId));
}

/**
 * Whether a run takes a listing for the profile: an approved title matches
 * (ADR 1065), or the title reads as one of the profile's occupations and no
 * excluded term is in it. A profile with no occupation is the title gate alone.
 */
export function profileAcceptsTitle(
  title: string,
  profile: { includedTitles: readonly string[]; excludedTerms: readonly string[]; occupationIds?: readonly string[] },
): boolean {
  if (matchTitle(title, { includedTitles: profile.includedTitles, excludedTerms: profile.excludedTerms }).accepted) {
    return true;
  }
  if (!acceptsByOccupation(title, profile.occupationIds ?? [])) return false;
  const excluded = matchTitle(title, { includedTitles: profile.excludedTerms, excludedTerms: [] }).accepted;
  return !excluded;
}

/** Only ids the taxonomy knows, once each, in the taxonomy's order. */
export function cleanOccupationIds(ids: readonly string[]): string[] {
  const wanted = new Set(ids.map((s) => s.trim()));
  return TAXONOMY.occupations.filter((o) => wanted.has(o.id)).map((o) => o.id);
}

/** Licence ids a profile may hold: the ones `readRequirements` can find in a posting. */
export const PROFILE_LICENSES = [
  'driving-license-b',
  'driving-license-c',
  'driving-license-d',
  'forklift-license',
  'nursing-license',
  'teaching-license',
  'electrician-license',
  'cpa-license',
  'firearm-license',
] as const;

export function cleanLicenses(ids: readonly string[]): string[] {
  const wanted = new Set(ids.map((s) => s.trim()));
  return PROFILE_LICENSES.filter((l) => wanted.has(l));
}
