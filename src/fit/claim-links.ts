import { titleHasKeyword } from '../filter';
import { sectorGroups } from '../sectors';
import type { DimensionScore, FitBreakdown, FitDimension } from './weighted';

/*
 * Which verified claims a fit score stands on (backlog item 14, ADR 1021).
 * Pure. The model grades a posting against a search; the person's verified
 * claims say whether they have what the posting asks for. Each dimension the
 * model graded from a quote gets the claims that back it, read by code, not
 * asked of a model: a claim whose skills the posting's quote names, a role
 * whose title shares a word with it, a career in the same sector. A term of
 * the search that the quote names and no verified claim backs is listed as
 * unbacked, so the page can say what is promised and not yet shown.
 *
 * The links never move the score: the score reads the posting against the
 * search (ADR 1012), and this is the record of the evidence beside it.
 */

export interface LinkableClaim {
  id: number;
  type: string;
  canonicalText: string;
  skills: readonly string[];
  role: string | null;
  employer: string | null;
}

export interface SearchTerms {
  stackRequired: readonly string[];
  stackNiceToHave: readonly string[];
}

/** At most this many claims a dimension: the strongest few, not the whole record. */
const MAX_LINKS = 5;
const MAX_UNBACKED = 8;
/** A role title's words that say nothing about which role it is: a level, a job noun, a joining word. */
const GENERIC_ROLE_WORDS = new Set([
  'senior', 'junior', 'lead', 'principal', 'staff', 'head', 'chief', 'sr', 'jr',
  'engineer', 'developer', 'manager', 'specialist', 'analyst', 'consultant', 'officer', 'associate', 'intern',
  'and', 'the', 'of', 'for', 'with',
]);
const MIN_ROLE_WORD = 3;

/** A term in a text on word boundaries (filter.ts's matcher, which reads a lowercase text). */
const names = (text: string, term: string) => titleHasKeyword(text.toLowerCase(), term);

function namesTerm(claim: LinkableClaim, term: string): boolean {
  return claim.skills.some((s) => s.toLowerCase() === term.toLowerCase()) || names(claim.canonicalText, term);
}

/** Each term the quote names, and the claims that name it. */
function byTerms(quote: string, terms: readonly string[], claims: readonly LinkableClaim[]): { ids: number[]; unbacked: string[] } {
  const named = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length > 0 && names(quote, t)))];
  if (named.length === 0) {
    // The search's own words are not in the quote: the claims whose skills it names still back it.
    return { ids: claims.filter((c) => c.skills.some((s) => s.trim().length > 0 && names(quote, s))).map((c) => c.id), unbacked: [] };
  }
  const ids: number[] = [];
  const unbacked: string[] = [];
  for (const term of named) {
    const backing = claims.filter((c) => namesTerm(c, term));
    if (backing.length === 0) unbacked.push(term);
    ids.push(...backing.map((c) => c.id));
  }
  return { ids, unbacked };
}

function roleWords(role: string): string[] {
  return role
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#.]+/u)
    .filter((w) => w.length >= MIN_ROLE_WORD && !GENERIC_ROLE_WORDS.has(w));
}

function byRole(quote: string, claims: readonly LinkableClaim[]): number[] {
  return claims
    .filter((c) => (c.type === 'experience' || c.type === 'project') && c.role)
    .filter((c) => {
      const own = roleWords(c.role!);
      // A role named by its job noun alone ("Engineer") links only when the quote names it whole.
      return own.length > 0 ? own.some((w) => names(quote, w)) : names(quote, c.role!.trim());
    })
    .map((c) => c.id);
}

function bySector(quote: string, claims: readonly LinkableClaim[]): number[] {
  const wanted = new Set(sectorGroups(quote));
  if (wanted.size === 0) return [];
  return claims.filter((c) => sectorGroups(`${c.employer ?? ''} ${c.canonicalText}`).some((g) => wanted.has(g))).map((c) => c.id);
}

export interface DimensionClaims {
  claimIds: number[];
  unbacked: string[];
}

/** The claims behind one dimension's quote. A dimension with no quote stands on no claim. */
export function claimsFor(dimension: FitDimension, quote: string | null, search: SearchTerms, claims: readonly LinkableClaim[]): DimensionClaims {
  if (quote === null) return { claimIds: [], unbacked: [] };
  let found: { ids: number[]; unbacked: string[] };
  switch (dimension) {
    case 'requirements':
      found = byTerms(quote, search.stackRequired, claims);
      break;
    case 'skills':
      found = byTerms(quote, [...search.stackRequired, ...search.stackNiceToHave], claims);
      break;
    case 'role':
      found = { ids: byRole(quote, claims), unbacked: [] };
      break;
    case 'domain':
      found = { ids: bySector(quote, claims), unbacked: [] };
      break;
    default:
      return { claimIds: [], unbacked: [] };
  }
  return { claimIds: [...new Set(found.ids)].sort((a, b) => a - b).slice(0, MAX_LINKS), unbacked: found.unbacked.slice(0, MAX_UNBACKED) };
}

/** The breakdown with each dimension's claims, and how many verified claims there were to read. */
export function withClaimLinks(breakdown: FitBreakdown, search: SearchTerms, claims: readonly LinkableClaim[]): FitBreakdown {
  const dimensions = breakdown.dimensions.map((d): DimensionScore => ({ ...d, ...claimsFor(d.dimension, d.quote, search, claims) }));
  return { ...breakdown, dimensions, claimsRead: claims.length };
}

/** The claim ids a breakdown stands on, every dimension together. */
export function linkedClaimIds(breakdown: FitBreakdown): number[] {
  return [...new Set(breakdown.dimensions.flatMap((d) => d.claimIds ?? []))].sort((a, b) => a - b);
}
