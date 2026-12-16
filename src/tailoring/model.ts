import { usableExternally, type ClaimRecord } from '../claims/model';
import { titleHasKeyword } from '../filter';
import { effectiveKeywords } from '../resume/keyword-overrides';
import type { MatchKeyword } from '../resume/prompts';
import type { RequirementLevel } from '../resume/score';
import { isTitleKeyword } from '../resume/title-keyword';

/*
 * The tailoring workspace for one job (ADR 1032). Pure. A stored comparison
 * says which of the posting's keywords the resume does not spell; the
 * person's verified claims say which of those they can stand behind. The
 * draft is built from the claims' own words only, each line naming the
 * claims it rests on: nothing is reworded here, no model is asked, and a term
 * no verified claim backs is never proposed. A verified claim the person
 * keeps private (confidential, secret, or external use off) backs nothing a
 * resume may say.
 *
 * Nothing here writes: the draft is read on a page and copied by hand.
 */

/** The verified claims a draft may quote: the strongest few, not the whole record. */
const MAX_BULLETS = 6;
const MAX_CLAIMS_PER_GAP = 5;
/** Claim types that read as a resume bullet; a skill or a language goes on the skills line. */
const BULLET_TYPES = new Set(['experience', 'achievement', 'project']);
const REQUIREMENT_ORDER: Record<RequirementLevel, number> = { must: 0, preferred: 1, nice: 2, context: 3 };

export type GapState = 'backed' | 'private' | 'unbacked';

export interface Gap {
  term: string;
  requirement: RequirementLevel;
  status: MatchKeyword['status'];
  primary: boolean;
  /** backed: a verified claim usable outside backs it; private: only a claim kept private does; unbacked: none. */
  state: GapState;
  /** The usable verified claims that name the term. */
  claimIds: number[];
  /** Verified claims that name it and are kept private: shown to the person, never quoted. */
  privateIds: number[];
}

export interface DraftLine {
  kind: 'skills' | 'bullet';
  /** A skills line's terms joined, or a claim's own words verbatim. */
  text: string;
  /** The gap terms this line answers. */
  terms: string[];
  claimIds: number[];
}

export interface Tailoring {
  gaps: Gap[];
  /** Keywords the resume already spells, of those the posting asks for. */
  present: number;
  lines: DraftLine[];
}

/** The spellings a keyword goes by: its own and the aliases the comparison found. */
function spellings(k: Pick<MatchKeyword, 'term' | 'aliases'>): string[] {
  return [...new Set([k.term, ...(k.aliases ?? [])].map((s) => s.trim()).filter((s) => s.length > 0))];
}

/** A claim names a term in its skills (whole words) or its own text. */
export function claimNames(claim: Pick<ClaimRecord, 'skills' | 'canonicalText'>, term: string): boolean {
  const lower = term.toLowerCase();
  return claim.skills.some((s) => s.toLowerCase() === lower || titleHasKeyword(s.toLowerCase(), term)) || titleHasKeyword(claim.canonicalText.toLowerCase(), term);
}

/**
 * The keywords a comparison asks for that the resume does not spell, hardest
 * first: the person's own levels applied, ignored rows and context dropped,
 * and the posting's own title left out (it is a headline, not a skill).
 */
export function keywordGaps(keywords: readonly MatchKeyword[], jobTitle: string): { gaps: MatchKeyword[]; present: number } {
  const wanted = effectiveKeywords([...keywords]).filter((k) => k.requirement !== 'context' && !isTitleKeyword(k, jobTitle));
  const gaps = wanted
    .filter((k) => k.status !== 'present')
    .sort(
      (a, b) =>
        REQUIREMENT_ORDER[a.requirement] - REQUIREMENT_ORDER[b.requirement] ||
        Number(b.primary) - Number(a.primary) ||
        a.priority - b.priority ||
        a.term.localeCompare(b.term),
    );
  return { gaps, present: wanted.length - gaps.length };
}

/** The workspace: each gap with the claims behind it, and the draft those claims allow. */
export function tailoring(keywords: readonly MatchKeyword[], jobTitle: string, claims: readonly ClaimRecord[]): Tailoring {
  const verified = claims.filter((c) => c.verificationStatus === 'verified');
  const { gaps: missing, present } = keywordGaps(keywords, jobTitle);
  const gaps: Gap[] = missing.map((k) => {
    const naming = verified.filter((c) => spellings(k).some((s) => claimNames(c, s)));
    const usable = naming.filter(usableExternally).map((c) => c.id);
    const held = naming.filter((c) => !usableExternally(c)).map((c) => c.id);
    return {
      term: k.term,
      requirement: k.requirement,
      status: k.status,
      primary: k.primary,
      state: usable.length > 0 ? 'backed' : held.length > 0 ? 'private' : 'unbacked',
      claimIds: usable.slice(0, MAX_CLAIMS_PER_GAP),
      privateIds: held.slice(0, MAX_CLAIMS_PER_GAP),
    };
  });
  return { gaps, present, lines: draftLines(gaps, verified) };
}

function draftLines(gaps: readonly Gap[], verified: readonly ClaimRecord[]): DraftLine[] {
  const backed = gaps.filter((g) => g.state === 'backed');
  if (backed.length === 0) return [];
  const lines: DraftLine[] = [
    { kind: 'skills', text: backed.map((g) => g.term).join(', '), terms: backed.map((g) => g.term), claimIds: [...new Set(backed.flatMap((g) => g.claimIds))].sort((a, b) => a - b) },
  ];
  // A bullet per claim, in the order the hardest gaps name them; one claim answering three terms is one bullet.
  const byClaim = new Map<number, string[]>();
  for (const gap of backed) {
    if (gap.requirement === 'nice') continue;
    for (const id of gap.claimIds) byClaim.set(id, [...(byClaim.get(id) ?? []), gap.term]);
  }
  const claimsById = new Map(verified.map((c) => [c.id, c]));
  for (const [id, terms] of byClaim) {
    const claim = claimsById.get(id);
    if (!claim || !BULLET_TYPES.has(claim.type)) continue;
    // The person's own approved wording first; otherwise the claim as verified.
    lines.push({ kind: 'bullet', text: claim.approvedVariants[0] ?? claim.canonicalText, terms, claimIds: [id] });
    if (lines.length > MAX_BULLETS) break;
  }
  return lines;
}
