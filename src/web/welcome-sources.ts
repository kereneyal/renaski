import type { UserMarkets } from '../source-catalog/markets';
import type { CatalogRow, ReconcilePlan } from '../source-catalog/reconcile';
import type { SourceSuggestion } from '../starter-packs/suggest';
import type { BoardSuggestion } from '../starter-packs/board-suggest';
import { placeName } from '../i18n/places';
import { t } from '../i18n/t';

const NOT_A_SOURCE = new Set(['MANUAL', 'BROWSER_PAGE', 'IMPORT']);

export interface RecommendedSource {
  key: string;
  companyId: number | null;
  catalogKey: string | null;
  name: string;
  reason: string;
  selected: boolean;
  needsConnection: boolean;
  techDetail: string;
  /** The row was already switched on before this screen: unticking it switches it off at Find jobs. */
  wasActive: boolean;
  /** A single catalog board offered by role and country (ADR 1078, Windows acceptance ONB-001): its catalog pick. */
  boardPick: string | null;
}

/**
 * Feeds that carry one field of work only, by catalog key or source type. A
 * search whose picked titles name none of these families leaves them unticked,
 * with the reason: a product search should not start on a back-end board.
 */
const FIELD_FEEDS: Readonly<Record<string, readonly string[]>> = {
  // fetchers/remotive.ts asks for category=software-dev only.
  'REMOTIVE:remotive': ['engineering'],
  'WEWORKREMOTELY:back-end-programming': ['engineering'],
  'WEWORKREMOTELY:full-stack-programming': ['engineering'],
  LARAJOBS_RSS: ['engineering'],
  GOLANGPROJECTS: ['engineering'],
};

/** The families a feed is limited to, or null when it carries every field. */
function feedFamilies(atsType: string, atsToken: string): readonly string[] | null {
  if (atsType === 'DOU' || atsType === 'DJINNI') return ['engineering'];
  return FIELD_FEEDS[`${atsType}:${atsToken}`] ?? FIELD_FEEDS[atsType] ?? null;
}

/** False when the search picked titles and the feed carries none of their fields. */
function fitsField(atsType: string, atsToken: string, families: readonly string[]): boolean {
  if (families.length === 0) return true;
  const feed = feedFamilies(atsType, atsToken);
  return feed === null || feed.some((f) => families.includes(f));
}

/**
 * Builds the Screen 3 source review list without mutating Company rows.
 * Preserves manually configured/active sources and keeps keyed sources
 * clearly marked when they require a separate connection.
 */
export function buildRecommendedSources(args: {
  rows: readonly CatalogRow[];
  plan: ReconcilePlan;
  suggestions: readonly SourceSuggestion[];
  markets: UserMarkets;
  disabledSources?: readonly string[];
  /** Single catalog boards hiring where the search looks (web/board-offers.ts), each with its reason worded. */
  boards?: readonly { suggestion: BoardSuggestion; pick: string; reason: string }[];
  /** The job-title families the search picked (board-suggest.ts:searchFamilies); empty = none picked. */
  families?: readonly string[];
}): RecommendedSource[] {
  const families = args.families ?? [];
  const out: RecommendedSource[] = [];
  const seenKeys = new Set<string>();
  const disabled = new Set(args.disabledSources ?? []);
  const marketLabel =
    args.markets.searched.length > 0
      ? args.markets.searched.slice(0, 3).map(placeName).join(', ')
      : args.markets.worldwideIntent
        ? placeName('WORLDWIDE')
        : '';

  const otherField = t('qs.sources.otherField');
  const addRow = (row: CatalogRow, reason: string, selected: boolean) => {
    if (NOT_A_SOURCE.has(row.atsType) || disabled.has(row.atsType)) return;
    const key = row.catalogKey ?? `${row.atsType}:${row.atsToken}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const fits = fitsField(row.atsType, row.atsToken, families);
    out.push({
      key: `company:${row.id}`,
      companyId: row.id,
      catalogKey: row.catalogKey,
      name: row.name,
      reason: fits ? reason : otherField,
      selected: selected && fits,
      needsConnection: false,
      techDetail: `${row.atsType} (${row.atsToken})`,
      wasActive: row.active,
      boardPick: null,
    });
  };

  for (const row of args.rows) {
    if (row.active) {
      addRow(row, marketLabel, true);
    }
  }

  for (const row of args.plan.enable) {
    addRow(row, marketLabel, true);
  }

  for (const def of args.plan.create) {
    if (!def.install || def.keyed) continue;
    const atsType = def.catalogKey.slice(0, def.catalogKey.indexOf(':'));
    if (disabled.has(atsType)) continue;
    if (seenKeys.has(def.catalogKey)) continue;
    seenKeys.add(def.catalogKey);
    const atsToken = def.catalogKey.slice(def.catalogKey.indexOf(':') + 1);
    const fits = fitsField(atsType, atsToken, families);
    out.push({
      key: `catalog:${def.catalogKey}`,
      companyId: null,
      catalogKey: def.catalogKey,
      name: def.install.name,
      reason: fits ? marketLabel : otherField,
      selected: fits,
      needsConnection: false,
      techDetail: def.catalogKey,
      wasActive: false,
      boardPick: null,
    });
  }

  for (const s of args.suggestions) {
    if (disabled.has(s.atsType)) continue;
    const key = `${s.atsType}:${s.atsToken}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const existing = args.rows.find((r) => r.atsType === s.atsType && r.atsToken === s.atsToken);
    const fits = fitsField(s.atsType, s.atsToken, families);
    out.push({
      key: existing ? `company:${existing.id}` : `catalog:${key}`,
      companyId: existing?.id ?? null,
      catalogKey: key,
      name: s.name,
      reason: fits ? s.reason : otherField,
      selected: s.state === 'on' && fits,
      needsConnection: s.state === 'missing',
      techDetail: key,
      wasActive: existing?.active ?? false,
      boardPick: null,
    });
  }

  // D2: a single board is ticked only where it was measured hiring the search's own titles in its places;
  // one that matched by place alone is listed, unticked, with what was measured.
  for (const b of args.boards ?? []) {
    const { board, reasons } = b.suggestion;
    if (disabled.has(board.atsType)) continue;
    const key = `${board.atsType}:${board.atsToken}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push({
      key: `board:${b.pick}`,
      companyId: null,
      catalogKey: null,
      name: board.name,
      reason: b.reason,
      selected: reasons.some((r) => (r.families?.length ?? 0) > 0),
      needsConnection: false,
      techDetail: key,
      wasActive: false,
      boardPick: b.pick,
    });
  }

  return out;
}

/**
 * Validates submitted source keys server-side against the eligible sources
 * presented on Screen 3. Rejects unknown, stale, or connection-required keys
 * and deduplicates approved selections.
 */
export function filterApprovedSources(
  submittedKeys: readonly string[],
  eligible: readonly RecommendedSource[],
): { approved: RecommendedSource[]; rejectedKeys: string[] } {
  const byKey = new Map<string, RecommendedSource>();
  for (const s of eligible) {
    if (!s.needsConnection) byKey.set(s.key, s);
  }
  const approved: RecommendedSource[] = [];
  const seen = new Set<string>();
  const rejectedKeys: string[] = [];
  for (const raw of submittedKeys) {
    const key = raw.trim();
    if (!key || seen.has(key)) continue;
    const match = byKey.get(key);
    if (match) {
      seen.add(key);
      approved.push(match);
    } else {
      rejectedKeys.push(key);
    }
  }
  return { approved, rejectedKeys };
}
