import { titleHasKeyword } from '../filter';
import { AUDIENCE_PROFILES, type Audience } from './audiences';
import { isCompetency, type Competency } from './competencies';
import { linkedEvidence, stateOf, storyText, unbackedStoryNumbers, verifyBlockers, type StoryEvidence, type StoryLike } from './model';

/*
 * Story matching (ADR 1057). Pure and deterministic: no model ranks the bank.
 * A story's place comes from three readings, each shown to the person:
 *
 * - relevance — the competencies it shows, weighted by what this interviewer's
 *   function rewards (audiences.ts), and the posting's terms its own words and
 *   its evidence name;
 * - evidence — verified by the person beats a complete draft beats an
 *   incomplete one, and a number nothing backs takes it to zero;
 * - impact — an outcome, a measured outcome the evidence states, a business
 *   or customer competency.
 *
 * Archived stories are never offered. The reasons are codes with their
 * values; the page words them.
 */

const MATCH_WEIGHTS = { relevance: 0.5, evidence: 0.3, impact: 0.2 } as const;

/** The most posting terms that count toward relevance; more says nothing new. */
const TERM_CAP = 5;
/** How many of the function's heaviest competencies a story can be asked to show. */
const TOP_COMPETENCIES = 3;

export interface MatchNeed {
  audience: Audience;
  /** The posting's terms (the brief's keywords, else the title's words). */
  terms: readonly string[];
}

export type MatchReason =
  | { code: 'competencies'; competencies: Competency[] }
  | { code: 'terms'; terms: string[] }
  | { code: 'verified' }
  | { code: 'measured' }
  | { code: 'unverified' }
  | { code: 'unbacked' };

export interface StoryMatch<S> {
  story: S;
  /** 0–100, a ranking aid — never a prediction. */
  score: number;
  parts: { relevance: number; evidence: number; impact: number };
  reasons: MatchReason[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function relevanceOf(story: StoryLike, linkedText: string, need: MatchNeed): { value: number; competencies: Competency[]; terms: string[] } {
  const weights = AUDIENCE_PROFILES[need.audience].weights;
  const ranked = (Object.values(weights) as number[]).sort((a, b) => b - a).slice(0, TOP_COMPETENCIES);
  const ceiling = ranked.reduce((a, b) => a + b, 0) || 1;
  const shown = story.competencies.filter(isCompetency).filter((c) => (weights[c] ?? 0) > 0);
  shown.sort((a, b) => (weights[b] ?? 0) - (weights[a] ?? 0));
  const got = shown.slice(0, TOP_COMPETENCIES).reduce((sum, c) => sum + (weights[c] ?? 0), 0);
  const haystack = `${storyText(story)}\n${linkedText}`.toLowerCase();
  const terms = [...new Set(need.terms.map((t) => t.trim()).filter(Boolean))].filter((t) => titleHasKeyword(haystack, t.toLowerCase()));
  const termShare = need.terms.length === 0 ? 0 : Math.min(terms.length, TERM_CAP) / Math.min(need.terms.length, TERM_CAP);
  const value = need.terms.length === 0 ? got / ceiling : 0.5 * (got / ceiling) + 0.5 * termShare;
  return { value: Math.min(1, value), competencies: shown.slice(0, TOP_COMPETENCIES), terms: terms.slice(0, TERM_CAP) };
}

/** Rank the bank's stories for one interview, best first. Archived stories are left out. */
export function rankStories<S extends StoryLike & { id: number }>(stories: readonly S[], evidence: readonly StoryEvidence[], need: MatchNeed): StoryMatch<S>[] {
  const out: StoryMatch<S>[] = [];
  for (const story of stories) {
    const state = stateOf(story.status);
    if (state === 'archived') continue;
    const linked = linkedEvidence(story, evidence);
    const linkedText = linked.map((e) => e.text).join('\n');
    const unbacked = unbackedStoryNumbers(story, linked).length > 0;
    const rel = relevanceOf(story, linkedText, need);
    const complete = verifyBlockers(story, evidence).length === 0;
    const evidenceScore = unbacked || linked.length === 0 ? 0 : state === 'verified' ? 1 : complete ? 0.6 : 0.3;
    const resultNumber = /\d/.test(story.result ?? '') && !unbacked;
    const impactful = story.competencies.includes('business_impact') || story.competencies.includes('customer_focus');
    const impact = (story.result?.trim() ? 0.4 : 0) + (resultNumber ? 0.4 : 0) + (impactful ? 0.2 : 0);
    const score = Math.round(100 * (MATCH_WEIGHTS.relevance * rel.value + MATCH_WEIGHTS.evidence * evidenceScore + MATCH_WEIGHTS.impact * impact));
    const reasons: MatchReason[] = [];
    if (rel.competencies.length > 0) reasons.push({ code: 'competencies', competencies: rel.competencies });
    if (rel.terms.length > 0) reasons.push({ code: 'terms', terms: rel.terms });
    if (state === 'verified') reasons.push({ code: 'verified' });
    else reasons.push({ code: 'unverified' });
    if (resultNumber) reasons.push({ code: 'measured' });
    if (unbacked) reasons.push({ code: 'unbacked' });
    out.push({ story, score, parts: { relevance: round2(rel.value), evidence: evidenceScore, impact: round2(impact) }, reasons });
  }
  return out.sort((a, b) => b.score - a.score || a.story.id - b.story.id);
}

const TITLE_STOP = new Set(['senior', 'junior', 'lead', 'staff', 'principal', 'the', 'and', 'for', 'with', 'remote', 'hybrid']);

/** The posting's terms: the brief's keywords when one is stored, else the title's own words. */
export function postingTerms(briefKeywords: readonly string[] | null, title: string): string[] {
  if (briefKeywords && briefKeywords.length > 0) return [...new Set(briefKeywords.map((k) => k.trim()).filter(Boolean))].slice(0, 20);
  return [...new Set(title.split(/[^\p{L}\p{N}+#.]+/u).filter((w) => w.length > 1 && !TITLE_STOP.has(w.toLowerCase())))];
}
