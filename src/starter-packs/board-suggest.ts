/**
 * Single boards worth adding for the running searches, wherever the catalog
 * files them (Smart Source Discovery, phase 2). Pure. A pack is a segment,
 * and a company sits in one segment only; what a board was measured to hire
 * for (`CatalogMarket`, written by the board check) can reach further: a US
 * company with offices in Tel Aviv is a source for a search in Israel.
 *
 * The rule is place first, on the same markets every other source answers to
 * (`source-catalog/markets.ts`):
 * - roles placed in a country the person lives in or searches, for a search
 *   that takes that arrangement;
 * - remote roles placed in such a country, for a search that takes remote;
 * - "remote worldwide" roles are offered only to a search that takes remote,
 *   and named as such: a role that says only "Remote · United States" is
 *   never read as open to someone in Israel.
 * A search that picked catalog titles (`Profile.titleIds`) counts only the
 * roles of those titles' families; the family of a posting is read by the
 * same title gate the search uses, never by a second matcher.
 * Every suggestion carries the measured counts and the date, so the reason is
 * a fact and not a score.
 */

import { deriveUserMarkets, type MarketProfile } from '../source-catalog/markets';
import { catalogTitle } from '../job-titles/catalog';
import type { CatalogMarket } from './board-check';
import { keyOf } from './resolve';

export interface MeasuredBoard {
  name: string;
  segment: string;
  atsType: string;
  atsToken: string;
  markets?: readonly CatalogMarket[];
  /** Postings that said worldwide / anywhere. */
  worldwide?: number;
  worldwideFamilies?: Record<string, number>;
  checkedAt?: string;
}

/**
 * `families` is set when the search picked catalog titles: the counts are
 * then the roles of those titles' families only (`job-titles/catalog.ts`),
 * read off the board's titles by the same title gate a search uses.
 */
export type BoardReason =
  | { kind: 'roles_in'; country: string; roles: number; remote: number; families?: string[] }
  | { kind: 'remote_in'; country: string; remote: number; families?: string[] }
  | { kind: 'remote_worldwide'; roles: number; families?: string[] };

/** What a search says beyond place: the catalog titles it picked (PR 268), if any. */
export interface BoardSearch extends MarketProfile {
  name: string;
  titleIds?: readonly string[] | null;
}

/** The families of a search's picked titles, in catalog order of first pick; empty = no titles picked. */
export function searchFamilies(search: Pick<BoardSearch, 'titleIds'>): string[] {
  const out: string[] = [];
  for (const id of search.titleIds ?? []) {
    const family = catalogTitle(id)?.family;
    if (family && !out.includes(family)) out.push(family);
  }
  return out;
}

function inFamilies(counts: Record<string, number> | undefined, families: readonly string[]): number {
  return families.reduce((n, f) => n + (counts?.[f] ?? 0), 0);
}

export interface BoardSuggestion {
  board: MeasuredBoard;
  reasons: BoardReason[];
  /** The searches the reasons came from. */
  searches: string[];
  /** Postings the reasons count, for the order. */
  weight: number;
  /** Countries the board was measured to place roles in. */
  countries: number;
}

export interface SuggestOptions {
  /** Boards already tracked, as `ATS:token`. */
  tracked: ReadonlySet<string>;
  /** Segments already offered whole; a board in one is left to its pack. */
  offeredPacks?: ReadonlySet<string>;
  limit?: number;
}

const DEFAULT_LIMIT = 30;

function acceptsOnsite(workplace: readonly string[]): boolean {
  return workplace.length === 0 || workplace.includes('ONSITE') || workplace.includes('HYBRID');
}

function acceptsRemote(workplace: readonly string[]): boolean {
  return workplace.length === 0 || workplace.includes('REMOTE');
}

function reasonsFor(board: MeasuredBoard, search: BoardSearch): BoardReason[] {
  const m = deriveUserMarkets([search]);
  // A search that names only a broad group ("Europe", "EU") hunts in all of
  // it; one that also names a country or a narrow group keeps to those.
  const broadOnly = m.searched.length === 0 && m.regionCountries.length === 0;
  const places = new Set([...m.residence, ...m.searched, ...m.regionCountries, ...(broadOnly ? m.broadCountries : [])]);
  const families = searchFamilies(search);
  const tagged = families.length > 0 ? { families } : {};
  const roles = (all: number, byFamily: Record<string, number> | undefined) => (families.length > 0 ? inFamilies(byFamily, families) : all);
  const reasons: BoardReason[] = [];
  for (const market of board.markets ?? []) {
    if (!places.has(market.country)) continue;
    const here = roles(market.roles, market.families);
    const remote = roles(market.remote, market.remoteFamilies);
    if (acceptsOnsite(search.workplace) && here > 0) {
      reasons.push({ kind: 'roles_in', country: market.country, roles: here, remote, ...tagged });
    } else if (acceptsRemote(search.workplace) && remote > 0) {
      reasons.push({ kind: 'remote_in', country: market.country, remote, ...tagged });
    }
  }
  const worldwide = roles(board.worldwide ?? 0, board.worldwideFamilies);
  if (acceptsRemote(search.workplace) && worldwide > 0 && m.hasLocation) {
    reasons.push({ kind: 'remote_worldwide', roles: worldwide, ...tagged });
  }
  return reasons;
}

function weightOf(reasons: readonly BoardReason[]): number {
  return reasons.reduce((n, r) => n + (r.kind === 'roles_in' ? r.roles : r.kind === 'remote_in' ? r.remote : r.roles), 0);
}

export function boardsForSearches(
  searches: readonly BoardSearch[],
  catalog: readonly MeasuredBoard[],
  opts: SuggestOptions,
): BoardSuggestion[] {
  const out: BoardSuggestion[] = [];
  for (const board of catalog) {
    if (opts.tracked.has(keyOf(board.atsType, board.atsToken))) continue;
    if (opts.offeredPacks?.has(board.segment)) continue;
    const reasons: BoardReason[] = [];
    const names: string[] = [];
    for (const s of searches) {
      const found = reasonsFor(board, s);
      if (found.length === 0) continue;
      names.push(s.name);
      for (const r of found) if (!reasons.some((x) => JSON.stringify(x) === JSON.stringify(r))) reasons.push(r);
    }
    if (reasons.length > 0) out.push({ board, reasons, searches: names, weight: weightOf(reasons), countries: board.markets?.length ?? 0 });
  }
  return out.sort((a, b) => b.weight - a.weight || a.board.name.localeCompare(b.board.name)).slice(0, opts.limit ?? DEFAULT_LIMIT);
}
