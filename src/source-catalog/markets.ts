import { countriesOf, isCountryCode, isRegionCode } from '../countries';

/*
 * Where the person's searches stand, as one value (ADR 1056). Pure. The place
 * they LIVE and the places they HUNT in make a market; remote work, moving and
 * a visa are kept beside it and never become a country: wanting to relocate
 * does not make every country relevant.
 */

/** What a running search says about place; every field a suggestion's search lacks is simply unsaid. */
export interface MarketProfile {
  name?: string;
  countries: readonly string[];
  regions: readonly string[];
  workplace: readonly string[];
  residence?: string | null;
  relocation?: string;
}

const WORLDWIDE = 'WORLDWIDE';
/**
 * A group with more members than this is a wish, not a market: EU, EEA,
 * Europe and EMEA. What they expand to can be offered, never switched on.
 */
const NARROW_REGION_MAX = 20;

export type MarketRole = 'residence' | 'search' | 'region' | 'broad-region';

/** One reason a country is in the markets, and the search that gave it. */
export interface MarketOrigin {
  country: string;
  role: MarketRole;
  /** The group it came through. */
  region?: string;
  profile: string;
}

export interface UserMarkets {
  /** Where the person lives. Not nationality: nothing here reads one. */
  residence: string[];
  /** Countries a running search names. */
  searched: string[];
  /** Groups a running search names, WORLDWIDE apart. */
  regions: string[];
  /** Members of narrow groups, less the two lists above. */
  regionCountries: string[];
  /** Members of broad groups, less the three lists above. */
  broadCountries: string[];
  remoteIntent: boolean;
  worldwideIntent: boolean;
  relocation: boolean;
  sponsorship: boolean;
  /** False until a search says a place: no market is ever guessed. */
  hasLocation: boolean;
  origins: MarketOrigin[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function isBroadRegion(region: string): boolean {
  return countriesOf(region).length > NARROW_REGION_MAX;
}

export function deriveUserMarkets(profiles: readonly MarketProfile[]): UserMarkets {
  const origins: MarketOrigin[] = [];
  const named = (p: MarketProfile) => p.name ?? '';
  const regions: string[] = [];
  let worldwideIntent = false;

  for (const p of profiles) {
    if (p.residence && isCountryCode(p.residence)) origins.push({ country: p.residence, role: 'residence', profile: named(p) });
    for (const c of p.countries) if (isCountryCode(c)) origins.push({ country: c, role: 'search', profile: named(p) });
    for (const region of p.regions) {
      if (region === WORLDWIDE) {
        worldwideIntent = true;
        continue;
      }
      if (!isRegionCode(region)) continue;
      regions.push(region);
      const role: MarketRole = isBroadRegion(region) ? 'broad-region' : 'region';
      for (const country of countriesOf(region)) origins.push({ country, role, region, profile: named(p) });
    }
  }

  const of = (role: MarketRole) => unique(origins.filter((o) => o.role === role).map((o) => o.country));
  const residence = of('residence');
  const searched = of('search').filter((c) => !residence.includes(c));
  const regionCountries = of('region').filter((c) => !residence.includes(c) && !searched.includes(c));
  const broadCountries = of('broad-region').filter((c) => !residence.includes(c) && !searched.includes(c) && !regionCountries.includes(c));

  return {
    residence,
    searched,
    regions: unique(regions),
    regionCountries,
    broadCountries,
    // An empty workplace list means any arrangement, remote among them.
    remoteIntent: profiles.some((p) => p.workplace.length === 0 || p.workplace.includes('REMOTE')),
    worldwideIntent,
    relocation: profiles.some((p) => p.relocation === 'yes' || p.relocation === 'sponsorship'),
    sponsorship: profiles.some((p) => p.relocation === 'sponsorship'),
    hasLocation: origins.length > 0 || worldwideIntent,
    origins,
  };
}
