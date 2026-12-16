import { definitionFor, installableDefinitions, isPackBoard, isUserType, seededDefinition } from './registry';
import { evaluateSourceApplicability } from './applicability';
import type { UserMarkets } from './markets';
import { readOrigin, type SourceDefinition, type SourceOrigin } from './model';
import { rolloutReached, type RolloutStage } from './rollout';

/*
 * What should change, as data (ADR 1056). Pure: `store.ts` applies the plan.
 * Nothing here can delete, and a row is the system's to switch only on proof:
 * it came from the seed or the reconciler, nobody touched it, and it is neither
 * pinned nor watched. Everything else is the person's.
 */

export interface CatalogRow {
  id: number;
  name: string;
  atsType: string;
  atsToken: string;
  active: boolean;
  watched: boolean;
  catalogKey: string | null;
  sourceOrigin: string;
  locationManaged: boolean;
  manualOverride: boolean;
  pinned: boolean;
}

/** Only rows this holds true for may be switched by anything but the person. */
export function systemManaged(row: Pick<CatalogRow, 'sourceOrigin' | 'locationManaged' | 'manualOverride' | 'pinned' | 'watched'>): boolean {
  return row.sourceOrigin === 'system' && row.locationManaged && !row.manualOverride && !row.pinned && !row.watched;
}

export interface BackfillChange {
  id: number;
  catalogKey: string | null;
  sourceOrigin: SourceOrigin;
  manualOverride: boolean;
  locationManaged: boolean;
}

function originOf(row: CatalogRow): SourceOrigin {
  const origin = readOrigin(row.sourceOrigin);
  if (origin !== 'legacy') return origin;
  if (seededDefinition(row.atsType, row.atsToken)) return 'system';
  if (isPackBoard(row.atsType, row.atsToken)) return 'starter_pack';
  if (isUserType(row.atsType)) return 'manual';
  // Not provably anyone's: it stays what it was, and is treated as the person's.
  return 'legacy';
}

/**
 * Where each existing row came from, only where type and token prove it. A
 * seeded row whose `active` differs from what the seed gave it was changed by
 * the person. Writes no `active`, so it runs at every stage; the seed's
 * untouched rows come under management from `backfill` on.
 */
export function planBackfill(rows: readonly CatalogRow[], stage: RolloutStage): BackfillChange[] {
  const changes: BackfillChange[] = [];
  for (const row of rows) {
    const sourceOrigin = originOf(row);
    const justClassified = readOrigin(row.sourceOrigin) === 'legacy' && sourceOrigin === 'system';
    const seeded = seededDefinition(row.atsType, row.atsToken);
    const touched = justClassified && seeded !== null && (row.active !== seeded.install?.seededActive || row.watched);
    const manualOverride = row.manualOverride || touched;
    const locationManaged = row.locationManaged || (rolloutReached(stage, 'backfill') && sourceOrigin === 'system' && !manualOverride && !row.pinned && !row.watched);
    const def = definitionFor(row.atsType, row.atsToken);
    const catalogKey = def.coverage === 'UNKNOWN' || def.coverage === 'USER_SUPPLIED' ? row.catalogKey : def.catalogKey;
    const same = sourceOrigin === row.sourceOrigin && manualOverride === row.manualOverride && locationManaged === row.locationManaged && catalogKey === row.catalogKey;
    if (!same) changes.push({ id: row.id, catalogKey, sourceOrigin, manualOverride, locationManaged });
  }
  return changes;
}

export interface ReconcilePlan {
  create: SourceDefinition[];
  enable: CatalogRow[];
  disable: CatalogRow[];
}

export const EMPTY_PLAN: ReconcilePlan = { create: [], enable: [], disable: [] };

/**
 * Create and switch on what fits, from `reconcile`; switch off what the
 * searches no longer reach, from `enforce`, and never on a guess: with no place
 * said nothing is out of market. Run twice, the second plan is empty.
 */
export function planReconcile(
  rows: readonly CatalogRow[],
  markets: UserMarkets,
  stage: RolloutStage,
  opts: { declined?: readonly string[] } = {},
): ReconcilePlan {
  if (!rolloutReached(stage, 'reconcile')) return EMPTY_PLAN;
  const declined = new Set(opts.declined ?? []);
  const byKey = new Map(rows.map((r) => [`${r.atsType}:${r.atsToken}`, r]));
  const create: SourceDefinition[] = [];
  const enable: CatalogRow[] = [];
  for (const def of installableDefinitions()) {
    if (!evaluateSourceApplicability(def, markets).autoEnable) continue;
    const row = byKey.get(def.catalogKey);
    if (!row) {
      if (!declined.has(def.catalogKey)) create.push(def);
    } else if (!row.active && systemManaged(row)) {
      enable.push(row);
    }
  }
  const disable =
    rolloutReached(stage, 'enforce') && markets.hasLocation
      ? rows.filter((r) => r.active && systemManaged(r) && evaluateSourceApplicability(definitionFor(r.atsType, r.atsToken), markets).status === 'OUT_OF_SCOPE')
      : [];
  return { create, enable, disable };
}

export function planIsEmpty(plan: ReconcilePlan): boolean {
  return plan.create.length === 0 && plan.enable.length === 0 && plan.disable.length === 0;
}

/**
 * The tick's own check, for a row the plan has not reached yet (a boot before
 * the reconcile, a change from another process). The person's rows always pass.
 */
export function fetchBlocked(row: CatalogRow, markets: UserMarkets, stage: RolloutStage): boolean {
  return rolloutReached(stage, 'enforce') && systemManaged(row) && outOfMarket(row, markets);
}

/** The searches said a place and this source is not in it. With no place said, nothing is. */
export function outOfMarket(row: Pick<CatalogRow, 'atsType' | 'atsToken'>, markets: UserMarkets): boolean {
  return markets.hasLocation && evaluateSourceApplicability(definitionFor(row.atsType, row.atsToken), markets).status === 'OUT_OF_SCOPE';
}

/** What one source's postings came to in one walk. */
export interface SourceYield {
  pulled: number;
  passedLocation: number;
  stored: number;
  scored: number;
}

export type SourceYieldTally = Map<number, SourceYield>;

export function tallyYield(tally: SourceYieldTally | undefined, companyId: number, key: keyof SourceYield): void {
  if (!tally) return;
  const row = tally.get(companyId) ?? { pulled: 0, passedLocation: 0, stored: 0, scored: 0 };
  row[key]++;
  tally.set(companyId, row);
}

export interface GeoTelemetry {
  pulled: number;
  passedLocation: number;
  stored: number;
  scored: number;
  /** Share of what was read that the place filter turned away; null when nothing was read. */
  geoWasteRate: number | null;
  /** Scored postings from sources the engine calls out of market: what enforcing would have cost. */
  usefulFromOutOfMarket: number;
  outOfMarketSources: number;
}

/** The numbers worth a log line once per walk, not a telemetry system. Rows with no entry read nothing. */
export function geoTelemetry(tally: SourceYieldTally, rows: readonly Pick<CatalogRow, 'id' | 'atsType' | 'atsToken'>[], markets: UserMarkets): GeoTelemetry {
  const sum = { pulled: 0, passedLocation: 0, stored: 0, scored: 0 };
  let usefulFromOutOfMarket = 0;
  let outOfMarketSources = 0;
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [id, y] of tally) {
    sum.pulled += y.pulled;
    sum.passedLocation += y.passedLocation;
    sum.stored += y.stored;
    sum.scored += y.scored;
    const row = byId.get(id);
    if (row && outOfMarket(row, markets)) {
      outOfMarketSources++;
      usefulFromOutOfMarket += y.scored;
    }
  }
  const geoWasteRate = sum.pulled === 0 ? null : Math.round(((sum.pulled - sum.passedLocation) / sum.pulled) * 1000) / 1000;
  return { ...sum, geoWasteRate, usefulFromOutOfMarket, outOfMarketSources };
}
