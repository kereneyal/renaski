/**
 * Whether a candidate board may join a starter pack (ADR 0017, ADR 1056).
 * Pure: the script `scripts/board-check-once.ts` reads the vendor and hands
 * the answer in. A board is `verified` only when three things hold:
 *
 * - it lists at least `MIN_JOBS_TO_ACCEPT` open postings (a 200 alone proves
 *   nothing: SmartRecruiters answers it for any slug, gotcha 13);
 * - it is the company's own: the vendor names the board after the company,
 *   or, where the vendor names nobody (Ashby, Lever), most postings name the
 *   company in their own text;
 * - at least one posting is placed in the segment's country by the location
 *   parser — the same reading the product makes of every stored job.
 *
 * Anything short of that is `unverified`, with the reasons, and stays out of
 * the catalog. Nothing here is guessed from a name or a URL.
 */

import { employerKey } from '../employer';
import { catalogTitle, catalogTitles, TITLE_CATALOG_VERSION } from '../job-titles/catalog';
import { titleGate, type TitleSettings } from '../job-titles/gate';
import { parseLocation, type LocationHints } from '../location';
import { MIN_JOBS_TO_ACCEPT } from './resolve';

/** Postings read for the identity check: enough to see a pattern, few enough to stay cheap. */
const IDENTITY_SAMPLE = 20;
/** Share of the sample that must name the company when the vendor names nobody. */
const IDENTITY_SHARE = 0.5;

export interface CandidateBoard {
  name: string;
  segment: string;
  atsType: string;
  atsToken: string;
  /** ISO code of the market the segment is held to (US, IL, …); null for a pack with no country of its own. */
  country: string | null;
}

export interface BoardPosting {
  /** The posting's own title; the family it belongs to is read from it. */
  title?: string;
  location: string;
  description: string;
  locationHints?: LocationHints;
}

export interface BoardAnswer {
  /** The vendor's own name for the board, when its API reports one. */
  boardName: string | null;
  postings: readonly BoardPosting[];
}

export type Identity = 'board_name' | 'posting_text' | 'none';

export type BoardReason =
  | 'no_open_jobs'
  | 'board_names_someone_else'
  | 'identity_unproven'
  | 'none_in_country';

export interface BoardVerdict {
  verdict: 'verified' | 'unverified';
  reasons: BoardReason[];
  identity: Identity;
  jobs: number;
  inCountry: number;
  /** Postings in the country that read remote: "remote in the US", never "remote anywhere". */
  remoteInCountry: number;
  /** Postings that say worldwide / anywhere. */
  worldwide: number;
}

/** True when `text` names the company as a run of whole words, after the one normaliser (ADR 0056). */
export function namesCompany(text: string, company: string): boolean {
  const key = employerKey(company);
  const hay = employerKey(text);
  if (key === null || hay === null) return false;
  return ` ${hay} `.includes(` ${key} `);
}

/** A vendor's board name against ours: the same words, or the same letters run together ("HigherLogic" / "Higher Logic"). */
function sameName(a: string, b: string): boolean {
  const compact = (n: string) => employerKey(n)?.replace(/ /g, '') ?? null;
  const x = compact(a);
  return namesCompany(a, b) || namesCompany(b, a) || (x !== null && x === compact(b));
}

function identityOf(candidate: CandidateBoard, answer: BoardAnswer): { identity: Identity; foreign: boolean } {
  if (answer.boardName !== null && answer.boardName.trim() !== '') {
    return sameName(answer.boardName, candidate.name) ? { identity: 'board_name', foreign: false } : { identity: 'none', foreign: true };
  }
  const sample = answer.postings.slice(0, IDENTITY_SAMPLE);
  if (sample.length === 0) return { identity: 'none', foreign: false };
  const naming = sample.filter((p) => namesCompany(p.description, candidate.name)).length;
  return { identity: naming / sample.length >= IDENTITY_SHARE ? 'posting_text' : 'none', foreign: false };
}

/** Where a board's postings were placed when it was read: one row per country. */
export interface CatalogMarket {
  country: string;
  /** Postings placed in the country. */
  roles: number;
  /** Of those, the ones that read remote: remote within that country. */
  remote: number;
  /** The roles by job-title family (`src/job-titles/`), and the remote ones; a family with none is absent. */
  families?: Record<string, number>;
  remoteFamilies?: Record<string, number>;
}

export interface BoardMarkets {
  markets: CatalogMarket[];
  /** Postings that said worldwide / anywhere. */
  worldwide: number;
  worldwideFamilies?: Record<string, number>;
  /** Postings read. */
  jobs: number;
}

/** Countries kept per board: the long tail of a global employer says little about a search. */
const MAX_MARKETS = 12;

/**
 * What a board's postings say about place, by the parser every stored job
 * goes through. A posting that names two countries counts in both; one that
 * names none counts in neither. Nothing is inferred from the company.
 */
export function measureMarkets(postings: readonly BoardPosting[]): BoardMarkets {
  const by = new Map<string, CatalogMarket>();
  let worldwide = 0;
  const worldwideFamilies: Record<string, number> = {};
  for (const p of postings) {
    const place = parseLocation(p.location, p.locationHints ?? {});
    const family = p.title ? titleFamily(p.title) : null;
    const remote = place.workplace === 'REMOTE';
    if (place.regions.includes('WORLDWIDE')) {
      worldwide++;
      if (family) bump(worldwideFamilies, family);
    }
    for (const country of place.countries) {
      const row = by.get(country) ?? { country, roles: 0, remote: 0, families: {}, remoteFamilies: {} };
      row.roles++;
      if (remote) row.remote++;
      if (family) {
        bump(row.families!, family);
        if (remote) bump(row.remoteFamilies!, family);
      }
      by.set(country, row);
    }
  }
  const markets = [...by.values()]
    .sort((a, b) => b.roles - a.roles || a.country.localeCompare(b.country))
    .slice(0, MAX_MARKETS)
    .map((m) => ({ ...m, families: nonEmpty(m.families), remoteFamilies: nonEmpty(m.remoteFamilies) }));
  return { markets, worldwide, worldwideFamilies: nonEmpty(worldwideFamilies), jobs: postings.length };
}

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function nonEmpty(counts: Record<string, number> | undefined): Record<string, number> | undefined {
  return counts && Object.keys(counts).length > 0 ? counts : undefined;
}

const ALL_TITLES: TitleSettings = {
  stackRequired: [],
  roleTypes: [],
  titleMatching: 'strict',
  titleIds: catalogTitles().map((title) => title.id),
  titleCatalogVersion: TITLE_CATALOG_VERSION,
};

/**
 * The job-title family a posting's title belongs to, by the title gate every
 * search uses (`job-titles/gate.ts:titleGate`) with every catalog title
 * picked: the most specific title wins. A title turned down only for its
 * level ("Principal Security Researcher") still says its family; a level is
 * a search's choice, not the board's. Null when no catalog title is in it.
 */
export function titleFamily(title: string): string | null {
  const gate = titleGate(title, ALL_TITLES);
  const id = gate.hit?.kind === 'catalog' ? gate.hit.titleId : gate.turnedDown.find((d) => d.reason === 'seniority')?.titleId;
  return id ? (catalogTitle(id)?.family ?? null) : null;
}

export function judgeBoard(candidate: CandidateBoard, answer: BoardAnswer): BoardVerdict {
  const reasons: BoardReason[] = [];
  const jobs = answer.postings.length;
  if (jobs < MIN_JOBS_TO_ACCEPT) reasons.push('no_open_jobs');

  const { identity, foreign } = identityOf(candidate, answer);
  if (foreign) reasons.push('board_names_someone_else');
  else if (identity === 'none' && jobs > 0) reasons.push('identity_unproven');

  let inCountry = 0;
  let remoteInCountry = 0;
  let worldwide = 0;
  for (const p of answer.postings) {
    const place = parseLocation(p.location, p.locationHints ?? {});
    if (place.regions.includes('WORLDWIDE')) worldwide++;
    if (candidate.country === null || !place.countries.includes(candidate.country)) continue;
    inCountry++;
    if (place.workplace === 'REMOTE') remoteInCountry++;
  }
  if (candidate.country !== null && jobs > 0 && inCountry === 0) reasons.push('none_in_country');

  return { verdict: reasons.length === 0 ? 'verified' : 'unverified', reasons, identity, jobs, inCountry, remoteInCountry, worldwide };
}
