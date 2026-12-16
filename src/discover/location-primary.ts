/*
 * Primary-location-first geographic resolution and filtering for Job Discovery.
 *
 * Key invariant (adapted from ahiraz/israel-job-search and Renaski ADR 0031):
 * Multi-office ATS payloads (Greenhouse `offices[]`, Lever `categories.allLocations`,
 * Ashby `secondaryLocations`) often list every company office alongside the job's
 * primary location. If a job's primary location is "Paris, France" and `offices[]`
 * also includes "Tel Aviv, Israel", the job MUST resolve to `['FR']` and MUST NOT
 * match an Israel (`IL`) search profile.
 *
 * Secondary locations are consulted ONLY when the primary location is blank or vague
 * (e.g. "Remote", "Hybrid", "Multiple Locations", "Global").
 *
 * Pure — no DB, no HTTP, no AI.
 */

import {
  COUNTRIES,
  PLACE_ALIAS_RE,
  PLACE_ALIASES,
  UPPERCASE_ALIASES,
  countriesOf,
  isCountryCode,
  isRegionCode,
  normalizePlace,
} from '../countries';
import {
  arrangementOnly,
  parseLocation,
  workplaceFromText,
  type WorkplaceCode,
} from '../location';

export type LocationConfidence =
  | 'source_structured'
  | 'parsed_primary'
  | 'parsed_full'
  | 'unknown';

export interface DiscoveryLocationInput {
  /** The primary location field from the ATS (e.g. `job.location.name` or first segment before `;`). */
  primaryLocation: string;
  /** Secondary locations/offices from the ATS (`offices[]`, `allLocations`, `secondaryLocations`). */
  secondaryLocations?: readonly string[];
  /** Full combined location string for display or fallback. */
  rawLocation?: string;
  /** Structured ISO country codes from the ATS when specific to this posting. */
  structuredCountries?: readonly string[];
  /** Structured city name from the ATS when specific to this posting. */
  structuredCity?: string | null;
  /** Structured workplace arrangement from the ATS. */
  workplace?: WorkplaceCode;
}

export interface ResolvedDiscoveryLocation {
  primaryText: string;
  countries: string[];
  regions: string[];
  city: string | null;
  workplace: WorkplaceCode;
  confidence: LocationConfidence;
}

const VAGUE_LOCATION_RE =
  /^(?:remote|hybrid|on[-_ ]?site|in[- ]?office|anywhere|worldwide|global|globally|multiple(?: locations| offices)?|various(?: locations| offices)?|flexible|all(?: locations| offices)|n\/a|tbd|unspecified|none|-+)$/i;

const CANONICAL_CITY_BY_KEY: ReadonlyMap<string, { city: string; country: string }> = buildCanonicalCities();

function buildCanonicalCities(): Map<string, { city: string; country: string }> {
  const map = new Map<string, { city: string; country: string }>();
  for (const c of COUNTRIES) {
    // Canonical English display name is the first ASCII city entry or the city itself
    for (const rawCity of c.cities) {
      const key = normalizePlace(rawCity);
      if (key.length > 0 && !map.has(key)) {
        map.set(key, { city: canonicalizeIsraeliCity(rawCity), country: c.code });
      }
    }
  }
  return map;
}

function canonicalizeIsraeliCity(city: string): string {
  const key = normalizePlace(city);
  switch (key) {
    case 'tel aviv':
    case 'tel aviv yafo':
    case 'tlv':
    case 'תל אביב':
      return 'Tel Aviv';
    case 'herzliya':
    case 'herzliya pituach':
    case 'הרצליה':
      return 'Herzliya';
    case 'raanana':
    case 'רעננה':
      return "Ra'anana";
    case 'petah tikva':
    case 'petach tikva':
    case 'פתח תקווה':
      return 'Petah Tikva';
    case 'haifa':
    case 'חיפה':
      return 'Haifa';
    case 'jerusalem':
    case 'ירושלים':
      return 'Jerusalem';
    case 'netanya':
    case 'נתניה':
      return 'Netanya';
    case 'beer sheva':
    case 'beersheba':
    case 'באר שבע':
      return "Be'er Sheva";
    case 'yokneam':
    case 'yoqneam':
    case 'יקנעם':
      return 'Yokneam';
    case 'caesarea':
    case 'קיסריה':
      return 'Caesarea';
    case 'rehovot':
    case 'רחובות':
      return 'Rehovot';
    case 'ramat gan':
    case 'רמת גן':
      return 'Ramat Gan';
    case 'givatayim':
    case 'גבעתיים':
      return 'Givatayim';
    case 'hod hasharon':
    case 'הוד השרון':
      return 'Hod Hasharon';
    case 'kfar saba':
    case 'כפר סבא':
      return 'Kfar Saba';
    case 'modiin':
    case 'מודיעין':
      return "Modi'in";
    case 'rosh haayin':
    case 'ראש העין':
      return 'Rosh HaAyin';
    case 'holon':
    case 'חולון':
      return 'Holon';
    case 'bnei brak':
    case 'בני ברק':
      return 'Bnei Brak';
    case 'or yehuda':
    case 'אור יהודה':
      return 'Or Yehuda';
    case 'ness ziona':
    case 'nes ziona':
    case 'נס ציונה':
      return 'Ness Ziona';
    case 'rishon lezion':
    case 'ראשון לציון':
      return 'Rishon LeZion';
    case 'ashdod':
    case 'אשדוד':
      return 'Ashdod';
    case 'ashkelon':
    case 'אשקלון':
      return 'Ashkelon';
    case 'yavne':
    case 'יבנה':
      return 'Yavne';
    default:
      return city;
  }
}

/**
 * Returns true if the location string contains no concrete geographic place
 * (e.g., empty, punctuation, "Remote", "Hybrid", "Multiple Locations", "Worldwide").
 */
export function isVagueLocation(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (VAGUE_LOCATION_RE.test(trimmed)) return true;
  if (arrangementOnly(trimmed)) return true;
  return false;
}

/**
 * Extract the first recognized city from a location segment.
 */
function extractCityFromText(text: string): string | null {
  const plain = text.replace(/\./g, '').replace(/[-–—]/g, ' ').replace(/\s+/g, ' ').trim();
  const normalized = normalizePlace(text);
  if (!normalized) return null;

  const exact = CANONICAL_CITY_BY_KEY.get(normalized);
  if (exact) return exact.city;

  for (const m of normalized.matchAll(PLACE_ALIAS_RE)) {
    const alias = m[0];
    if (UPPERCASE_ALIASES.has(alias) && !plain.includes(alias.toUpperCase())) continue;
    const hit = PLACE_ALIASES.get(alias);
    if (hit?.kind === 'city') {
      return CANONICAL_CITY_BY_KEY.get(alias)?.city ?? alias;
    }
  }
  return null;
}

/**
 * Resolve a discovery candidate's location using primary-first semantics.
 *
 * 1. Extract the primary segment (`primaryLocation.split(';')[0]`).
 * 2. If the primary segment is concrete (non-vague) or structured countries are provided,
 *    parse ONLY the primary segment + structured hints. Secondary locations are ignored
 *    for country/city resolution so a multi-office listing with a foreign primary location
 *    does not leak into local results.
 * 3. Only if the primary segment is empty or vague (e.g. "Remote" or "Multiple Locations")
 *    do we inspect `secondaryLocations` or `rawLocation`.
 */
export function resolveDiscoveryLocation(input: DiscoveryLocationInput): ResolvedDiscoveryLocation {
  const rawPrimary = (input.primaryLocation ?? '').trim();
  const primarySegment = (rawPrimary.split(';')[0] ?? '').trim();
  const structuredCountries = (input.structuredCountries ?? [])
    .map((c) => c.trim().toUpperCase())
    .filter(isCountryCode);

  const structuredWorkplace =
    input.workplace && input.workplace !== 'UNKNOWN' ? input.workplace : undefined;

  const primaryVague = isVagueLocation(primarySegment);

  // Case 1: Primary location is concrete or structured countries are present
  if (!primaryVague || structuredCountries.length > 0) {
    const parsedPrimary = parseLocation(primarySegment, {
      countries: structuredCountries,
      workplace: structuredWorkplace,
    });

    // If primarySegment had concrete text that resolved to a country or region,
    // or structuredCountries were supplied, lock to primary!
    if (parsedPrimary.countries.length > 0 || parsedPrimary.regions.length > 0) {
      const structuredCity = input.structuredCity?.trim() || null;
      const city =
        (structuredCity ? CANONICAL_CITY_BY_KEY.get(normalizePlace(structuredCity))?.city ?? structuredCity : null) ??
        extractCityFromText(primarySegment);

      const workplace =
        parsedPrimary.workplace !== 'UNKNOWN'
          ? parsedPrimary.workplace
          : workplaceFromText(input.rawLocation ?? rawPrimary);

      const confidence: LocationConfidence =
        structuredCountries.length > 0 ? 'source_structured' : 'parsed_primary';

      return {
        primaryText: primarySegment || rawPrimary,
        countries: parsedPrimary.countries,
        regions: parsedPrimary.regions,
        city,
        workplace,
        confidence,
      };
    }

    // Primary segment was non-vague text (e.g. an unrecognized foreign city like "Wakanda"),
    // so do NOT fall back to secondary offices!
    const workplace =
      parsedPrimary.workplace !== 'UNKNOWN'
        ? parsedPrimary.workplace
        : workplaceFromText(input.rawLocation ?? rawPrimary);

    return {
      primaryText: primarySegment,
      countries: [],
      regions: [],
      city: input.structuredCity?.trim() || null,
      workplace,
      confidence: 'unknown',
    };
  }

  // Case 2: Primary segment is empty or vague ("Remote", "Hybrid", "Multiple Locations").
  // Fall back to secondaryLocations / rawLocation.
  const fallbackParts = [
    rawPrimary,
    ...(input.secondaryLocations ?? []),
    input.rawLocation ?? '',
  ]
    .map((s) => s.trim())
    .filter(Boolean);

  const fallbackText = fallbackParts.join('; ');
  const parsedFull = parseLocation(fallbackText, {
    countries: structuredCountries,
    workplace: structuredWorkplace,
  });

  const city =
    (input.structuredCity?.trim()
      ? CANONICAL_CITY_BY_KEY.get(normalizePlace(input.structuredCity.trim()))?.city ?? input.structuredCity.trim()
      : null) ?? extractCityFromText(fallbackText);

  const confidence: LocationConfidence =
    parsedFull.countries.length > 0 || parsedFull.regions.length > 0 ? 'parsed_full' : 'unknown';

  return {
    primaryText: primarySegment || rawPrimary || (input.rawLocation ?? '').trim(),
    countries: parsedFull.countries,
    regions: parsedFull.regions,
    city,
    workplace: parsedFull.workplace,
    confidence,
  };
}

export interface DiscoveryLocationPreferences {
  countries: readonly string[];
  regions?: readonly string[];
  cities?: readonly string[];
  workplace?: readonly WorkplaceCode[];
}

/**
 * Determine whether a resolved discovery location satisfies a Search Profile's
 * location and workplace preferences.
 *
 * Rules:
 * - Workplace: if `prefs.workplace` is non-empty and not all 3 arrangements,
 *   an explicit `resolved.workplace !== 'UNKNOWN'` must be in `prefs.workplace`.
 *   (`UNKNOWN` workplace is permitted so postings that omit arrangement tags are not dropped.)
 * - Country/Region: if `prefs.countries` or `prefs.regions` are specified,
 *   the posting must match at least one requested country or region (never matching
 *   `countries: []` when a specific country like `IL` is required).
 * - Cities: if `prefs.cities` is non-empty, and the posting resolved a specific city,
 *   the city must match one of `prefs.cities` (normalized).
 */
export function matchesDiscoveryLocation(
  resolved: ResolvedDiscoveryLocation,
  prefs: DiscoveryLocationPreferences,
): boolean {
  if (prefs.workplace && prefs.workplace.length > 0 && prefs.workplace.length < 3) {
    if (resolved.workplace !== 'UNKNOWN' && !prefs.workplace.includes(resolved.workplace)) {
      return false;
    }
  }

  const wantedCountries = new Set(prefs.countries.map((c) => c.toUpperCase()).filter(isCountryCode));
  const wantedRegions = new Set((prefs.regions ?? []).map((r) => r.toUpperCase()).filter(isRegionCode));

  for (const reg of wantedRegions) {
    for (const c of countriesOf(reg)) wantedCountries.add(c);
  }

  if (wantedCountries.size > 0 || wantedRegions.size > 0) {
    const countryHit = resolved.countries.some((c) => wantedCountries.has(c));
    const regionHit = resolved.regions.some((r) => wantedRegions.has(r));
    if (!countryHit && !regionHit) {
      return false;
    }
  }

  if (prefs.cities && prefs.cities.length > 0) {
    const wantedCities = new Set(
      prefs.cities
        .map((c) => CANONICAL_CITY_BY_KEY.get(normalizePlace(c))?.city ?? normalizePlace(c))
        .map((c) => normalizePlace(c))
        .filter(Boolean),
    );
    if (wantedCities.size > 0) {
      if (!resolved.city) return false;
      const resolvedCityNorm = normalizePlace(resolved.city);
      if (!wantedCities.has(resolvedCityNorm)) return false;
    }
  }

  return true;
}
