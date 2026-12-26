import { catalogTitle, type Seniority } from './job-titles/catalog';

/*
 * The seniority a search asks the classifier for (owner decision D5,
 * 2026-12-26). It is the person's own ticked levels; with none ticked, the
 * levels of the catalog titles the search picked, said as such; with neither,
 * no preference: never a level chosen for the person.
 */

export type SeniorityPreference =
  | { kind: 'ticked'; levels: string[] }
  | { kind: 'titles'; levels: Seniority[] }
  | { kind: 'none' };

/** Levels in the catalog's order of rank, each once. */
const RANK: readonly Seniority[] = [
  'intern', 'junior', 'associate', 'mid', 'senior', 'staff', 'principal', 'lead',
  'manager', 'group-manager', 'director', 'head', 'vp', 'c-level',
];

export function seniorityPreference(profile: { seniority: readonly string[]; titleIds?: readonly string[] | null }): SeniorityPreference {
  if (profile.seniority.length > 0) return { kind: 'ticked', levels: [...profile.seniority] };
  const found = new Set<Seniority>();
  for (const id of profile.titleIds ?? []) {
    const level = catalogTitle(id)?.seniority;
    if (level) found.add(level);
  }
  const levels = RANK.filter((level) => found.has(level));
  return levels.length > 0 ? { kind: 'titles', levels } : { kind: 'none' };
}

/** The prompt's words for it (English: prompts are not translated). */
export function seniorityForPrompt(pref: SeniorityPreference, none: string): string {
  if (pref.kind === 'ticked') return pref.levels.join(' / ');
  if (pref.kind === 'titles') return `${pref.levels.join(' / ')} (the levels of the job titles this search picked; no level was ticked)`;
  return none;
}
