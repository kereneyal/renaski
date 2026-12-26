import { catalogTitle } from '../job-titles/catalog';

/*
 * Whether a search's seniority pills disagree with the job titles it picked
 * (Windows acceptance ONB-003), pure. The pills are read only by AI scoring,
 * as a preference; the title gate reads the level of each picked catalog
 * title. Picked "Director of Product" with Junior and Mid ticked tells the
 * model two different things. This says so; it never changes either value.
 */

/** A level's place on one ladder, from the pills' words and the catalog's (`catalog.json` "seniority"). */
const RANK: Readonly<Record<string, number>> = {
  intern: 0,
  junior: 1,
  associate: 1,
  mid: 2,
  senior: 3,
  staff: 4,
  lead: 4,
  manager: 4,
  'group-manager': 5,
  principal: 5,
  head: 6,
  director: 6,
  vp: 7,
  'c-level': 8,
};

export type SeniorityNote = 'below-titles' | 'above-titles';

/**
 * 'below-titles' when every ticked level is more than one step under every
 * picked title's level, 'above-titles' for the reverse; null when they meet,
 * or when either side says nothing.
 */
export function seniorityNote(titleIds: readonly string[], seniority: readonly string[]): SeniorityNote | null {
  const titles = titleIds.map((id) => RANK[catalogTitle(id)?.seniority ?? '']).filter((r): r is number => r !== undefined);
  const ticked = seniority.map((s) => RANK[s]).filter((r): r is number => r !== undefined);
  if (titles.length === 0 || ticked.length === 0) return null;
  if (Math.max(...ticked) < Math.min(...titles) - 1) return 'below-titles';
  if (Math.min(...ticked) > Math.max(...titles) + 1) return 'above-titles';
  return null;
}
