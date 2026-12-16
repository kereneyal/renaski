import { CATALOG } from '../starter-packs/catalog';
import { evaluateSourceApplicability, type ApplicabilityVerdict } from './applicability';
import type { UserMarkets } from './markets';
import { readOrigin, type SourceDefinition } from './model';
import { definitionFor, installableDefinitions, PACK_DEFINITIONS } from './registry';

/*
 * Where a source sits on /sources, and what its chips say (ADR 1056). Pure, and
 * it decides nothing the engine did not: the same verdict, shown. Every row of
 * the person's stays in sight, in the open, whatever its market.
 */

export const OPEN_GROUPS = ['residence', 'searched', 'worldwide', 'yours'] as const;
export const FOLDED_GROUPS = ['review', 'other', 'historical'] as const;
export type SourceGroup = (typeof OPEN_GROUPS)[number] | (typeof FOLDED_GROUPS)[number];

export type ChipKind = 'country' | 'search' | 'region' | 'remote_worldwide' | 'possible' | 'sponsorship' | 'manual' | 'pinned' | 'out_of_scope' | 'unverified' | 'no_geo_filter' | 'needs_location';

export interface Chip {
  kind: ChipKind;
  /** The country or group a chip names. */
  place?: string;
}

export interface PlacedRow {
  atsType: string;
  atsToken: string;
  active: boolean;
  watched: boolean;
  sourceOrigin: string;
  manualOverride: boolean;
  pinned: boolean;
}

export interface Placement {
  group: SourceGroup;
  chips: Chip[];
  verdict: ApplicabilityVerdict;
}

function theirs(row: PlacedRow): boolean {
  return readOrigin(row.sourceOrigin) !== 'system' || row.manualOverride || row.pinned || row.watched;
}

function marketGroup(verdict: ApplicabilityVerdict): SourceGroup | null {
  if (verdict.status !== 'RELEVANT') return null;
  if (verdict.reasons.includes('residence')) return 'residence';
  if (verdict.reasons.includes('searched') || verdict.reasons.includes('region')) return 'searched';
  if (verdict.reasons.includes('user_supplied')) return null;
  return 'worldwide';
}

function verdictChips(verdict: ApplicabilityVerdict, markets: UserMarkets): Chip[] {
  const chips: Chip[] = [];
  const resident = verdict.countries.filter((c) => markets.residence.includes(c));
  const searched = verdict.countries.filter((c) => !markets.residence.includes(c));
  if (verdict.reasons.includes('residence')) for (const place of resident) chips.push({ kind: 'country', place });
  if (verdict.reasons.includes('searched')) for (const place of searched.filter((c) => markets.searched.includes(c))) chips.push({ kind: 'search', place });
  if (verdict.reasons.includes('region')) for (const place of searched.filter((c) => markets.regionCountries.includes(c)).slice(0, 2)) chips.push({ kind: 'region', place });
  if (verdict.reasons.includes('remote_worldwide')) chips.push({ kind: 'remote_worldwide' });
  if (verdict.reasons.includes('sponsorship')) chips.push({ kind: 'sponsorship' });
  if (verdict.status === 'POSSIBLY_RELEVANT' && !verdict.reasons.includes('needs_location')) chips.push({ kind: 'possible' });
  if (verdict.reasons.includes('needs_location')) chips.push({ kind: 'needs_location' });
  if (verdict.status === 'UNKNOWN') chips.push({ kind: 'unverified' });
  if (verdict.reasons.includes('no_geo_filter')) chips.push({ kind: 'no_geo_filter' });
  else if (verdict.status === 'OUT_OF_SCOPE' && !verdict.reasons.includes('needs_location')) chips.push({ kind: 'out_of_scope' });
  return chips;
}

export function placeSource(row: PlacedRow, markets: UserMarkets, hasHistory: boolean): Placement {
  const verdict = evaluateSourceApplicability(definitionFor(row.atsType, row.atsToken), markets);
  const own = theirs(row);
  const chips = [...(row.pinned ? [{ kind: 'pinned' as const }] : []), ...(own ? [{ kind: 'manual' as const }] : []), ...verdictChips(verdict, markets)];
  const group: SourceGroup =
    marketGroup(verdict) ?? (own ? 'yours' : verdict.status === 'UNKNOWN' ? 'review' : verdict.status === 'OUT_OF_SCOPE' && !row.active && hasHistory ? 'historical' : 'other');
  return { group, chips, verdict };
}

/** Something the catalog holds and this install does not. */
export interface CatalogOffer {
  key: string;
  name: string;
  careerUrl: string | null;
  /** A starter pack is previewed on the add page, never added from a list. */
  pack: boolean;
  keyed: boolean;
  group: SourceGroup;
  chips: Chip[];
  note: string | null;
}

function offerOf(def: SourceDefinition, name: string, careerUrl: string | null, pack: boolean, markets: UserMarkets): CatalogOffer | null {
  const verdict = evaluateSourceApplicability(def, markets);
  if (verdict.status === 'UNKNOWN') return null;
  return { key: def.catalogKey, name, careerUrl, pack, keyed: def.keyed === true, group: marketGroup(verdict) ?? 'other', chips: verdictChips(verdict, markets), note: def.note ?? null };
}

/** What could be added, placed like the rows: employers' reference boards are no offer, an unmeasured feed is no recommendation. */
export function catalogOffers(tracked: ReadonlySet<string>, markets: UserMarkets): CatalogOffer[] {
  const rows = installableDefinitions()
    .filter((d) => d.coverage !== 'EMPLOYER_BOARD' && !tracked.has(d.catalogKey))
    .flatMap((d) => offerOf(d, d.install?.name ?? d.catalogKey, d.install?.careerUrl ?? null, false, markets) ?? []);
  const packs = CATALOG.segments.flatMap((s) => {
    const def = PACK_DEFINITIONS[s.id];
    const whole = CATALOG.companies.filter((c) => c.segment === s.id).every((c) => tracked.has(`${c.atsType}:${c.atsToken}`));
    return def && !whole ? (offerOf(def, s.label, null, true, markets) ?? []) : [];
  });
  return [...packs, ...rows];
}
