import { unbackedIn } from './numbers';
import { cuedCompetencies, type Competency } from './competencies';

/*
 * The career story bank (ADR 1057). Pure: what a story is missing, the
 * focused questions that would complete it, whether it may be verified, the
 * first drafts read off Career Master, and what an edit does to a verified
 * story.
 *
 * The rules that matter:
 * - A story rests on evidence: the Career Master items (and verified claims)
 *   it links. Their text is the only support a number in the story has.
 * - Verifying is the person's act, and code refuses it while the story lacks
 *   what it needs (an action, an outcome, evidence) or states a number that no
 *   linked evidence states. The answer is never "make one up": the person adds
 *   the number to Career Master, or takes it out.
 * - A draft read off Career Master copies the item's words verbatim and
 *   invents nothing: the challenge and the personal action stay empty, and the
 *   questions ask for them.
 * - Editing a verified story's facts returns it to draft.
 */

export const STORY_STATES = ['draft', 'verified', 'archived'] as const;
export type StoryState = (typeof STORY_STATES)[number];

/** How the bank shows a story: verified, archived, a draft, or a draft that still lacks a required part. */
export type StoryDisplay = 'verified' | 'archived' | 'draft' | 'incomplete';

/** The parts of a story, in telling order. */
const STORY_PARTS = ['situation', 'challenge', 'task', 'action', 'result', 'lessons'] as const;
export type StoryPart = (typeof STORY_PARTS)[number];

/** The parts verification requires; the rest are asked for but optional. */
const REQUIRED_PARTS: readonly StoryPart[] = ['action', 'result'];

export interface StoryLike {
  title: string;
  situation: string | null;
  challenge: string | null;
  task: string | null;
  action: string | null;
  result: string | null;
  lessons: string | null;
  competencies: readonly string[];
  careerItemIds: readonly number[];
  claimIds: readonly number[];
  status: string;
}

/** One evidence item a story may lean on: its text, by source. */
export interface StoryEvidence {
  source: 'career' | 'claim';
  id: number;
  text: string;
  /** Career Master's level, or `verified` for a verified claim. */
  level: string;
}

export function stateOf(status: string): StoryState {
  return (STORY_STATES as readonly string[]).includes(status) ? (status as StoryState) : 'draft';
}

const filled = (v: string | null | undefined): boolean => Boolean(v && v.trim());

/** The parts the story leaves empty, in telling order. */
export function missingParts(story: Pick<StoryLike, StoryPart>): StoryPart[] {
  return STORY_PARTS.filter((p) => !filled(story[p]));
}

export function hasEvidence(story: Pick<StoryLike, 'careerItemIds' | 'claimIds'>): boolean {
  return story.careerItemIds.length + story.claimIds.length > 0;
}

/** The story's own words, every part, for the number check and the matcher. */
export function storyText(story: Pick<StoryLike, 'title' | StoryPart>): string {
  return [story.title, ...STORY_PARTS.map((p) => story[p] ?? '')].filter(Boolean).join('\n');
}

/** The evidence a story links, out of what exists. Unknown ids drop out. */
export function linkedEvidence(story: Pick<StoryLike, 'careerItemIds' | 'claimIds'>, evidence: readonly StoryEvidence[]): StoryEvidence[] {
  const items = new Set(story.careerItemIds);
  const claims = new Set(story.claimIds);
  return evidence.filter((e) => (e.source === 'career' ? items.has(e.id) : claims.has(e.id)));
}

/** Every number the story states that its linked evidence does not. */
export function unbackedStoryNumbers(story: Pick<StoryLike, 'title' | StoryPart>, linked: readonly StoryEvidence[]): string[] {
  const support = linked.map((e) => e.text).join('\n');
  return unbackedIn(storyText(story), support);
}

/** "I", "my", "me" — whether the story says what the candidate did, not only what "we" did. Also handles Hebrew pronouns and first-person past-tense verb endings (תי). */
export function namesPersonalContribution(text: string | null): boolean {
  if (!text) return false;
  if (/(^|[^\p{L}])(i|my|me|myself)([^\p{L}]|$)/iu.test(text)) return true;
  // Hebrew: explicit first-person pronoun, or first-person past-tense verb (word ending in תי)
  if (/[֐-׿]/.test(text)) {
    const HE_PRONOUNS = new Set(['אני', 'שלי', 'אותי', 'עצמי']);
    return text.split(/\s+/).some((w) => {
      const stripped = w.replace(/[,."'!?:;—–]/g, '');
      return HE_PRONOUNS.has(stripped) || (stripped.endsWith('תי') && /[א-ת]/.test(stripped));
    });
  }
  return false;
}

export type VerifyBlocker = { code: 'missing_part'; part: StoryPart } | { code: 'no_evidence' } | { code: 'unbacked_number'; number: string };

/** Why the person may not verify this story yet; empty when they may. */
export function verifyBlockers(story: StoryLike, evidence: readonly StoryEvidence[]): VerifyBlocker[] {
  const out: VerifyBlocker[] = [];
  for (const part of REQUIRED_PARTS) if (!filled(story[part])) out.push({ code: 'missing_part', part });
  const linked = linkedEvidence(story, evidence);
  if (linked.length === 0) out.push({ code: 'no_evidence' });
  for (const n of unbackedStoryNumbers(story, linked)) out.push({ code: 'unbacked_number', number: n });
  return out;
}

export function displayOf(story: StoryLike, evidence: readonly StoryEvidence[]): StoryDisplay {
  const state = stateOf(story.status);
  if (state !== 'draft') return state;
  return verifyBlockers(story, evidence).length > 0 ? 'incomplete' : 'draft';
}

export type ClarifyCode = 'situation' | 'challenge' | 'task' | 'action' | 'result' | 'lessons' | 'personal' | 'outcome_number' | 'evidence' | 'unbacked';

export interface Clarification {
  code: ClarifyCode;
  /** The number the question is about, for `unbacked`. */
  number?: string;
}

const MAX_QUESTIONS = 4;

/**
 * The few questions that would most improve the story, most important first:
 * a number nothing backs, missing evidence, then the empty parts, then a
 * personal contribution the action does not show, then an outcome with no
 * measure the evidence could give. At most four, so the page asks only the
 * essentials.
 */
export function clarifications(story: StoryLike, evidence: readonly StoryEvidence[]): Clarification[] {
  const linked = linkedEvidence(story, evidence);
  const out: Clarification[] = [];
  for (const n of unbackedStoryNumbers(story, linked)) out.push({ code: 'unbacked', number: n });
  if (linked.length === 0) out.push({ code: 'evidence' });
  const order: StoryPart[] = ['action', 'result', 'challenge', 'task', 'situation', 'lessons'];
  for (const part of order) if (!filled(story[part])) out.push({ code: part });
  if (filled(story.action) && !namesPersonalContribution(story.action)) out.push({ code: 'personal' });
  if (filled(story.result) && !/\d/.test(story.result ?? '') && linked.some((e) => /\d/.test(e.text))) {
    out.push({ code: 'outcome_number' });
  }
  return out.slice(0, MAX_QUESTIONS);
}

/** The facts of a story: an edit that changes one of these returns a verified story to draft. */
const FACT_FIELDS = ['title', 'situation', 'challenge', 'task', 'action', 'result', 'lessons'] as const;

function factsChanged(before: StoryLike, after: Omit<StoryLike, 'status'>): boolean {
  if (FACT_FIELDS.some((f) => (before[f] ?? '').trim() !== (after[f] ?? '').trim())) return true;
  const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');
  return !same(before.careerItemIds, after.careerItemIds) || !same(before.claimIds, after.claimIds);
}

/** The status a story keeps after an edit: a verified one whose facts moved goes back to draft. */
export function statusAfterEdit(before: StoryLike, after: Omit<StoryLike, 'status'>): StoryState {
  const state = stateOf(before.status);
  return state === 'verified' && factsChanged(before, after) ? 'draft' : state;
}

/** A Career Master item as the drafter reads it. */
export interface CareerSeed {
  id: number;
  kind: string;
  text: string;
  employer: string | null;
  role: string | null;
}

export interface StoryDraft {
  title: string;
  situation: string | null;
  result: string;
  competencies: Competency[];
  careerItemIds: number[];
}

const SEED_KINDS = new Set(['achievement', 'project']);
const TITLE_WORDS = 8;
const MAX_DRAFTS = 20;

function titleOf(text: string): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const head = words.slice(0, TITLE_WORDS).join(' ').replace(/[.,;:—–-]+$/, '');
  return words.length > TITLE_WORDS ? `${head}…` : head;
}

/**
 * First drafts read off the person's confirmed, achieved Career Master items
 * (the caller passes only `usableAsResumeFact` ones): one per achievement or
 * project no story links yet. The item's words become the outcome verbatim;
 * the role and employer become the context. Nothing else is filled in.
 */
export function draftsFromCareer(seeds: readonly CareerSeed[], stories: readonly Pick<StoryLike, 'careerItemIds'>[]): StoryDraft[] {
  const linked = new Set(stories.flatMap((s) => s.careerItemIds));
  return seeds
    .filter((s) => SEED_KINDS.has(s.kind) && !linked.has(s.id) && s.text.trim())
    .slice(0, MAX_DRAFTS)
    .map((s) => {
      const where = [s.role, s.employer].filter(Boolean).join(' · ');
      return { title: titleOf(s.text), situation: where || null, result: s.text.trim(), competencies: cuedCompetencies(s.text), careerItemIds: [s.id] };
    });
}
