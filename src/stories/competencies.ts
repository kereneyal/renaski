import { titleHasKeyword } from '../filter';

/*
 * The competencies a career story can demonstrate (ADR 1057). Pure. A
 * competency is a key the code compares; its words live in the catalog
 * (`stories.competency.<key>`). The cue words are how a story or a posting is
 * read for one without a model: whole words, English, deliberately short —
 * the person picks the competencies of their own story, and the cues only
 * propose.
 */

export const COMPETENCIES = [
  'ownership',
  'leadership',
  'technical_depth',
  'problem_solving',
  'delivery',
  'collaboration',
  'communication',
  'conflict_resolution',
  'customer_focus',
  'business_impact',
  'strategy',
  'mentoring',
  'adaptability',
  'innovation',
] as const;
export type Competency = (typeof COMPETENCIES)[number];

export function isCompetency(v: string): v is Competency {
  return (COMPETENCIES as readonly string[]).includes(v);
}

const CUES: Record<Competency, readonly string[]> = {
  ownership: ['owned', 'ownership', 'accountable', 'responsible for', 'end-to-end', 'end to end', 'drove'],
  leadership: ['led', 'lead', 'leadership', 'managed', 'manager', 'head of', 'team of', 'director'],
  technical_depth: ['architecture', 'architected', 'designed', 'scalable', 'performance', 'infrastructure', 'system', 'platform', 'technical'],
  problem_solving: ['solved', 'debugged', 'root cause', 'diagnosed', 'investigated', 'troubleshooting', 'problem'],
  delivery: ['delivered', 'shipped', 'launched', 'released', 'deadline', 'on time', 'rollout', 'migration'],
  collaboration: ['cross-functional', 'collaborated', 'partnered', 'stakeholders', 'together with', 'aligned'],
  communication: ['presented', 'communicated', 'documentation', 'wrote', 'explained', 'workshop'],
  conflict_resolution: ['conflict', 'disagreement', 'negotiated', 'pushback', 'resolved', 'escalation'],
  customer_focus: ['customer', 'customers', 'client', 'clients', 'users', 'user experience', 'satisfaction', 'nps'],
  business_impact: ['revenue', 'cost', 'costs', 'saved', 'savings', 'growth', 'profit', 'conversion', 'retention', 'roi'],
  strategy: ['strategy', 'strategic', 'roadmap', 'vision', 'prioritized', 'long-term'],
  mentoring: ['mentored', 'coached', 'trained', 'onboarded', 'hired', 'hiring', 'grew the team'],
  adaptability: ['pivot', 'pivoted', 'changed', 'adapted', 'uncertainty', 'ambiguity', 'new domain'],
  innovation: ['introduced', 'invented', 'prototype', 'pioneered', 'new approach', 'automated', 'automation'],
};

/** The competencies a text's own words cue, in COMPETENCIES order. A proposal, never a verdict. */
export function cuedCompetencies(text: string): Competency[] {
  const lower = text.toLowerCase();
  return COMPETENCIES.filter((c) => CUES[c].some((cue) => titleHasKeyword(lower, cue)));
}

/** The cue words a competency is read by — what an answer that shows it tends to say. */
export function competencyCues(c: Competency): readonly string[] {
  return CUES[c];
}

/** Clean a list of submitted competency keys: known ones, once each, in COMPETENCIES order. */
export function cleanCompetencies(values: readonly string[]): Competency[] {
  const set = new Set(values);
  return COMPETENCIES.filter((c) => set.has(c));
}
