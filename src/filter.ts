import { countriesOf } from './countries';
import { residenceCovered } from './eligibility';
import { seenVersion, titleGate, titleMatchingOf } from './job-titles/gate';
import { titleHasKeyword } from './title-words';

export { titleHasKeyword } from './title-words';
import type { WorkplaceCode } from './location';

/** The group that, on a search with named places, means "and remote roles open worldwide". */
const WORLDWIDE = 'WORLDWIDE';

/** A stored or parsed job: the string for the city rule, the columns for the sets (ADR 0031). */
export interface FilterableJob {
  title: string;
  location: string;
  workplace: WorkplaceCode;
  countries: string[];
  regions: string[];
  /** The posting's text, read only by the deal-breaker gate; absent = the title alone. */
  description?: string | null;
}

/** What a search says about itself (ADR 0032): codes, never names. */
export interface FilterProfile {
  stackRequired: string[];
  roleTypes: string[];
  stackExclude: string[];
  /** ISO-2 codes; empty with empty regions = anywhere. */
  countries: string[];
  /** Group codes from the gazetteer (EU, EUROPE, WORLDWIDE, …). */
  regions: string[];
  /** Arrangements the search accepts; empty = any. */
  workplace: WorkplaceCode[];
  onsiteCities: string[];
  /**
   * Where the candidate lives (ADR 0033), an ISO-2 code; absent or null =
   * not said. A remote posting restricted to that country is open to them.
   */
  residence?: string | null;
  /**
   * Phrases that turn a posting away wherever they appear — title or text —
   * before any model is asked (ADR 1008). Absent = none.
   */
  dealBreakers?: string[];
  /**
   * Job title matching (job-titles/gate.ts): `flexible` (absent — every
   * search saved before the catalog), `strict` or `all`, the catalog titles
   * picked and the variations turned off, on or added.
   */
  titleMatching?: string | null;
  titleIds?: string[];
  titleVariationsOff?: string[];
  titleVariationsOn?: string[];
  titleVariationsExtra?: string[];
  titleCatalogVersion?: number | null;
}

/**
 * What a search's base filter reads, as one string: two searches with the
 * same key turn the same postings away before any model is asked. The order
 * and the case of a list do not matter to the filter, so they do not here.
 */
export function filterKey(profile: FilterProfile): string {
  const list = (values: readonly string[]): string[] => [...new Set(values.map((v) => v.trim().toLowerCase()))].sort();
  const fields = [
    'stackRequired',
    'roleTypes',
    'stackExclude',
    'countries',
    'regions',
    'workplace',
    'onsiteCities',
    'dealBreakers',
    'titleIds',
    'titleVariationsOff',
    'titleVariationsOn',
    'titleVariationsExtra',
  ] as const satisfies readonly (keyof FilterProfile)[];
  const lists = fields.map((field) => list(profile[field] ?? []));
  // A flexible search and one saved before the catalog read the same: the key, and so "what changed", stays theirs.
  const mode = titleMatchingOf(profile.titleMatching);
  const version = (profile.titleIds ?? []).length > 0 ? seenVersion(profile) : null;
  return JSON.stringify(mode === 'flexible' && version === null ? lists : [...lists, mode, version]);
}

/**
 * Whether two versions of a search admit different postings before any
 * model is asked. A saved search that changed only its notes, its thresholds
 * or its resume turns the same postings away as it did (#448).
 */
export function filterChanged(before: FilterProfile, after: FilterProfile): boolean {
  return filterKey(before) !== filterKey(after);
}

/**
 * ADR 0028: with several searches running, a posting is admitted when ANY of
 * them admits it — a plain union, and free, because the gate is pure string
 * work. `passesBaseFilter` stays single-profile on purpose: the per-search
 * answer is what the classifier prompt and the alert routing need, and a
 * function that took an array would have to invent a meaning for "the"
 * profile's excludes.
 *
 * No active searches means nothing is admitted. That is not a degenerate
 * case to paper over — a deployment with every search switched off has asked
 * for silence, and the tick says so in its stats.
 */
export function passesAnyBaseFilter(
  job: FilterableJob,
  profiles: readonly FilterProfile[],
): boolean {
  return anyBaseFilterReason(job, profiles) === null;
}

/**
 * Why the base filter turned a posting away, gate by gate: no title keyword,
 * an excluded word in the title, a deal breaker in the title or the text
 * (ADR 1008), an arrangement the search does not accept, a place outside the
 * search's. The search funnel counts them (TASKS §20),
 * because "why do I get nothing?" is answered by which gate took the jobs.
 */
export const FILTER_REASONS = ['title', 'excluded', 'dealBreaker', 'workplace', 'place'] as const;
export type FilterReason = (typeof FILTER_REASONS)[number];

/**
 * For the union: null when any search admits the posting, else the reason of
 * the search that got it furthest — a posting that matched one search's
 * titles and missed its places is a "place" miss, whatever the other searches
 * made of its title. With no search at all the first gate is the reason.
 */
export function anyBaseFilterReason(
  job: FilterableJob,
  profiles: readonly FilterProfile[],
): FilterReason | null {
  let furthest: FilterReason = 'title';
  for (const profile of profiles) {
    const reason = baseFilterReason(job, profile);
    if (reason === null) return null;
    if (FILTER_REASONS.indexOf(reason) > FILTER_REASONS.indexOf(furthest)) furthest = reason;
  }
  return furthest;
}

export function passesBaseFilter(
  job: FilterableJob,
  profile: FilterProfile,
): boolean {
  return baseFilterReason(job, profile) === null;
}

/** The gate that turned the posting away for this search, or null when it passes. */
export function baseFilterReason(
  job: FilterableJob,
  profile: FilterProfile,
): FilterReason | null {
  // 1. The title gate (job-titles/gate.ts). Flexible — every search saved
  //    before the catalog — is what this gate always was: a target role or a
  //    core skill in the title admits the job to Claude, and the classifier
  //    decides whether the tech matches. Strict asks for a title; "all"
  //    opens the gate and leaves the ones below.
  if (!titleGate(job.title, profile).pass) return 'title';

  // 2. Exclude — any match in title rejects.
  if (excludedTerm(job.title, profile) !== null) return 'excluded';

  // 3. Deal breakers — a phrase anywhere in the posting rejects (ADR 1008).
  if (dealBreakerIn(job, profile.dealBreakers ?? []) !== null) return 'dealBreaker';

  // 4. Location.
  return locationReason(job, profile);
}

/** The first of the search's excluded title words the title names, or null. */
export function excludedTerm(title: string, profile: Pick<FilterProfile, 'stackExclude'>): string | null {
  const lower = title.toLowerCase();
  return profile.stackExclude.find((k) => titleHasKeyword(lower, k)) ?? null;
}

/**
 * The first of the search's deal breakers the posting names, in its title or
 * its text, or null. Whole words, by the same rule as the title keywords
 * (`titleHasKeyword`), so "on-call" meets "on call" and "oncall", and "shift"
 * never reads "shifting". The match is literal: a posting that says "no
 * on-call" names "on-call" too — the editor's hint says so.
 */
export function dealBreakerIn(job: Pick<FilterableJob, 'title' | 'description'>, dealBreakers: readonly string[]): string | null {
  const phrases = dealBreakers.map((p) => p.trim()).filter((p) => p.length > 0);
  if (phrases.length === 0) return null;
  const texts = [job.title, job.description ?? ''].map((text) => text.toLowerCase()).filter((text) => text.length > 0);
  return phrases.find((phrase) => texts.some((text) => titleHasKeyword(text, phrase))) ?? null;
}

/**
 * The gate is deliberately loose: it rejects only what the columns prove
 * incompatible and leaves every "unknown" to the classifier, which reads the
 * whole description. Three questions, in order:
 *   - a listed on-site city in the string admits the job outright;
 *   - an arrangement the search does not accept rejects it;
 *   - when both sides name places, they must overlap — groups expand to
 *     their members, so PL is inside EU and "Europe" reaches an EU search.
 */
function locationReason(job: FilterableJob, profile: FilterProfile): FilterReason | null {
  const location = job.location.toLowerCase();
  // A city by its name: "Austin, TX" admits "Austin, Texas" too, and never every location with "tx" in it (#607).
  const cities = profile.onsiteCities.map((c) => (c.split(',')[0] ?? '').trim().toLowerCase()).filter((c) => c.length > 0);
  if (cities.some((c) => location.includes(c))) return null;

  if (
    job.workplace !== 'UNKNOWN' &&
    profile.workplace.length > 0 &&
    !profile.workplace.includes(job.workplace)
  ) {
    return 'workplace';
  }

  return placeCheck(job, profile) === 'outside' ? 'place' : null;
}

/**
 * Where a posting stands against one search's places, read off the stored
 * columns (ADR 1078):
 *   open        nothing to compare: the posting names no place, or the
 *               search hunts anywhere (no place, or the Worldwide group alone);
 *   inside      a place the search names, or a remote role open worldwide
 *               (or to the candidate's own country) for a search that also
 *               takes worldwide remote;
 *   unverified  the arrangement is unknown and the place is outside the
 *               search: it may be remote, so it is kept, never as a verified
 *               match (`placeUnverifiedFor`);
 *   outside     a known arrangement outside the search's places.
 *
 * "Worldwide remote" (the Worldwide group next to named places) opens only a
 * remote posting with no restriction of its own: it never opens an on-site or
 * hybrid role abroad, nor a remote one locked to another country ("Remote -
 * USA"), unless that country is where the candidate lives.
 */
export type PlaceCheck = 'open' | 'inside' | 'unverified' | 'outside';

export function placeCheck(
  job: Pick<FilterableJob, 'workplace' | 'countries' | 'regions'>,
  profile: Pick<FilterProfile, 'countries' | 'regions' | 'residence'>,
): PlaceCheck {
  if (job.countries.length === 0 && job.regions.length === 0) return 'open';
  if (profile.countries.length === 0 && profile.regions.length === 0) return 'open';
  const worldwide = profile.regions.includes(WORLDWIDE);
  const named = { countries: profile.countries, regions: profile.regions.filter((r) => r !== WORLDWIDE) };
  // The Worldwide group alone is "anywhere", as the settings pill has always meant it.
  if (named.countries.length === 0 && named.regions.length === 0) return 'open';
  if (placesOverlap(job, named)) return 'inside';
  if (worldwide && job.workplace === 'REMOTE') {
    if (job.regions.includes(WORLDWIDE)) return 'inside';
    const residence = profile.residence ?? null;
    if (residence !== null && residenceCovered(job, residence)) return 'inside';
  }
  return job.workplace === 'UNKNOWN' ? 'unverified' : 'outside';
}

/**
 * True when every search that admits the posting admits it only as
 * `unverified`: its place is outside all of them and its arrangement is
 * unknown. Such a posting is stored and shown with "Location unverified",
 * and no model is asked about it on its own (ADR 1078): a person opens it,
 * or presses Re-classify.
 */
export function placeUnverifiedFor(job: FilterableJob, profiles: readonly FilterProfile[]): boolean {
  let admitted = false;
  for (const profile of profiles) {
    if (baseFilterReason(job, profile) !== null) continue;
    admitted = true;
    const cities = profile.onsiteCities.map((c) => (c.split(',')[0] ?? '').trim().toLowerCase()).filter((c) => c.length > 0);
    if (cities.some((c) => job.location.toLowerCase().includes(c))) return false;
    if (placeCheck(job, profile) !== 'unverified') return false;
  }
  return admitted;
}

/** Set intersection that understands groups on both sides. */
export function placesOverlap(
  job: Pick<FilterableJob, 'countries' | 'regions'>,
  profile: Pick<FilterProfile, 'countries' | 'regions'>,
): boolean {
  const wanted = new Set([...profile.countries, ...profile.regions.flatMap(countriesOf)]);
  if (job.countries.some((c) => wanted.has(c))) return true;
  return job.regions.some(
    (r) => profile.regions.includes(r) || countriesOf(r).some((c) => wanted.has(c)),
  );
}
