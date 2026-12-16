import { countriesOf } from '../countries';
import { strongEvidence, type SourceDefinition } from './model';
import { isBroadRegion, type UserMarkets } from './markets';

/*
 * Does this source serve these markets (ADR 1056). Pure, and the only place
 * that decides it: onboarding, suggestions, starter packs, the reconciler, the
 * fetch gate and /sources all ask here, so they cannot disagree.
 */

const APPLICABILITY = ['RELEVANT', 'POSSIBLY_RELEVANT', 'OUT_OF_SCOPE', 'UNKNOWN'] as const;
export type Applicability = (typeof APPLICABILITY)[number];

const REASON_CODES = [
  'residence',
  'searched',
  'region',
  'broad_region',
  'named_market',
  'remote_worldwide',
  'remote_unproven',
  'worldwide_unproven',
  'worldwide_intent',
  'sponsorship',
  'relocation_not_a_market',
  'needs_location',
  'remote_only',
  'not_in_markets',
  'no_geo_filter',
  'weak_evidence',
  'user_supplied',
  'coverage_unknown',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export interface ApplicabilityVerdict {
  status: Applicability;
  /** First the one that decided. */
  reasons: ReasonCode[];
  /** The market countries that matched, residence first. */
  countries: string[];
  /** The searches behind them, once each. */
  profiles: string[];
  /** The reconciler may switch this on with nobody asking. */
  autoEnable: boolean;
}

/**
 * The countries a definition speaks for by name, or through a group small
 * enough to mean something. A broad group proves little about one member, and
 * a multi-market feed reaches only the places it can actually be asked for.
 */
function firmPlaces(def: SourceDefinition): Set<string> {
  const regions = def.coverage === 'MULTI_MARKET' ? [] : def.regions.filter((r) => !isBroadRegion(r));
  return new Set([...def.countries, ...regions.flatMap(countriesOf)]);
}

/** Members of the broad groups a definition names: at most a maybe (ADR 1056: EMEA holds Israel, and proves nothing about it). */
function loosePlaces(def: SourceDefinition): Set<string> {
  if (def.coverage === 'MULTI_MARKET') return new Set();
  return new Set(def.regions.filter(isBroadRegion).flatMap(countriesOf));
}

function verdict(def: SourceDefinition, status: Applicability, reasons: ReasonCode[], countries: string[] = [], profiles: string[] = []): ApplicabilityVerdict {
  return {
    status,
    reasons,
    countries,
    profiles,
    autoEnable: status === 'RELEVANT' && def.activation === 'auto-eligible' && strongEvidence(def) && def.keyed !== true,
  };
}

function profilesFor(markets: UserMarkets, countries: readonly string[]): string[] {
  return [...new Set(markets.origins.filter((o) => countries.includes(o.country) && o.profile !== '').map((o) => o.profile))];
}

/** A market the source names, on the person's own word. */
function namedMatch(def: SourceDefinition, markets: UserMarkets): ApplicabilityVerdict | null {
  const firm = firmPlaces(def);
  const hit = (list: readonly string[]) => list.filter((c) => firm.has(c));
  const residence = hit(markets.residence);
  const searched = hit(markets.searched);
  const region = hit(markets.regionCountries);
  const countries = [...residence, ...searched, ...region];
  const reasons: ReasonCode[] = [];
  if (residence.length > 0) reasons.push('residence');
  if (searched.length > 0) reasons.push('searched');
  if (region.length > 0 || def.regions.some((r) => markets.regions.includes(r))) reasons.push('region');

  if (reasons.length > 0) {
    if (def.sponsorshipFocus && markets.sponsorship) reasons.push('sponsorship');
    const strong = strongEvidence(def);
    return verdict(def, strong ? 'RELEVANT' : 'POSSIBLY_RELEVANT', strong ? reasons : [...reasons, 'weak_evidence'], countries, profilesFor(markets, countries));
  }
  const loose = loosePlaces(def);
  const broad = [...hit(markets.broadCountries), ...[...markets.residence, ...markets.searched, ...markets.regionCountries, ...markets.broadCountries].filter((c) => loose.has(c))];
  if (broad.length > 0) return verdict(def, 'POSSIBLY_RELEVANT', ['broad_region'], broad, profilesFor(markets, broad));
  return null;
}

/** A board with no place of its own: eligibility is all there is to go by. */
function worldwide(def: SourceDefinition, markets: UserMarkets): ApplicabilityVerdict {
  const named = namedMatch(def, markets);
  if (named !== null) return { ...named, reasons: ['named_market', ...named.reasons] };

  const remoteBoard = def.coverage === 'REMOTE_WORLDWIDE';
  if (!markets.hasLocation) {
    return strongEvidence(def) ? verdict(def, 'POSSIBLY_RELEVANT', ['needs_location']) : verdict(def, 'OUT_OF_SCOPE', ['needs_location']);
  }
  if (remoteBoard && !markets.remoteIntent) return verdict(def, 'OUT_OF_SCOPE', ['remote_only']);
  if (!remoteBoard && !markets.remoteIntent && !markets.worldwideIntent) return verdict(def, 'OUT_OF_SCOPE', ['not_in_markets']);
  if (strongEvidence(def)) return verdict(def, 'RELEVANT', [remoteBoard ? 'remote_worldwide' : 'worldwide_intent']);
  return verdict(def, 'POSSIBLY_RELEVANT', [remoteBoard ? 'remote_unproven' : 'worldwide_unproven']);
}

function placed(def: SourceDefinition, markets: UserMarkets): ApplicabilityVerdict {
  if (!markets.hasLocation) return verdict(def, 'OUT_OF_SCOPE', ['needs_location']);
  if (def.remoteOnly && !markets.remoteIntent) return verdict(def, 'OUT_OF_SCOPE', ['remote_only']);
  const match = namedMatch(def, markets);
  if (match !== null) return match;
  // The vendor cannot be asked for this place, and a global feed is not a filtered one.
  if (def.coverage === 'MULTI_MARKET' && def.queryCapability !== 'HARD_GEO_FILTER') return verdict(def, 'OUT_OF_SCOPE', ['no_geo_filter']);
  if (markets.worldwideIntent) return verdict(def, 'POSSIBLY_RELEVANT', ['worldwide_intent']);
  return verdict(def, 'OUT_OF_SCOPE', markets.relocation ? ['not_in_markets', 'relocation_not_a_market'] : ['not_in_markets']);
}

export function evaluateSourceApplicability(def: SourceDefinition, markets: UserMarkets): ApplicabilityVerdict {
  switch (def.coverage) {
    case 'USER_SUPPLIED':
      return verdict(def, 'RELEVANT', ['user_supplied']);
    case 'UNKNOWN':
      return verdict(def, 'UNKNOWN', ['coverage_unknown']);
    case 'WORLDWIDE':
    case 'REMOTE_WORLDWIDE':
      return worldwide(def, markets);
    case 'EMPLOYER_BOARD':
      // An employer nobody placed cannot be judged, in or out.
      return def.countries.length === 0 && def.regions.length === 0 ? verdict(def, 'UNKNOWN', ['coverage_unknown']) : placed(def, markets);
    case 'COUNTRIES':
    case 'REGIONS':
    case 'MULTI_MARKET':
      return placed(def, markets);
  }
}
