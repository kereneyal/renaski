import type { BoardLaneKey } from './jobs-board';

/*
 * The jobs "Add a round" and the offer form offer (pure). The list is the
 * Jobs board's own: the same lanes, the same rules for who stands in them
 * (no dismissed job, no muted company, no cross-listed copy, no scored New
 * posting under the search's floor), and one line for one card, so a role
 * posted in several places is offered once. Before this the picker took the
 * 100 newest postings of any status but Dismissed: on an install that reads
 * aggregators, the jobs one interviews for (applied, saved) fell off the end
 * and postings the board never shows took their place.
 *
 * Order: the jobs an interview is most likely about first — applied and on
 * through the stages, then saved, alerted, new, and the ended ones last.
 */

/** The board's lanes in the order the picker lists them. Dismissed is never offered. */
export const CHOICE_LANES = ['APPLIED', 'FINAL', 'OFFER', 'SAVED', 'ALERTED', 'NEW', 'ENDED'] as const satisfies readonly BoardLaneKey[];
export type ChoiceLane = (typeof CHOICE_LANES)[number];

export interface ChoiceRow {
  id: number;
  title: string;
  /** Who hires, as the board names it. */
  company: string;
  lane: ChoiceLane;
}

export interface JobChoice {
  id: number;
  title: string;
  company: string | null;
}

export interface JobChoiceGroup {
  /** Null for the job the page was opened for, listed above the lanes. */
  lane: ChoiceLane | null;
  jobs: JobChoice[];
}

/** The board's card key: one company, one title (`routes/board.tsx`). */
const choiceKey = (company: string, title: string): string => `${company.toLowerCase().trim()}|${title.toLowerCase().trim()}`;

/**
 * Rows in any order → groups in `CHOICE_LANES` order, a company and title
 * listed once (the first lane wins: an applied copy hides its new twin).
 * `include` is a job the page must offer whatever the board says — the one in
 * `?job=`, or the job an offer being edited is about: it is listed first when
 * no lane carries it, because a form without its job reads as "that job is gone".
 */
export function groupChoices(rows: readonly ChoiceRow[], include: Omit<ChoiceRow, 'lane'> | null = null): JobChoiceGroup[] {
  const seen = new Set<string>();
  const ids = new Set<number>();
  const groups: JobChoiceGroup[] = [];
  for (const lane of CHOICE_LANES) {
    const jobs: JobChoice[] = [];
    for (const row of rows) {
      if (row.lane !== lane || ids.has(row.id)) continue;
      const key = choiceKey(row.company, row.title);
      if (seen.has(key) && row.id !== include?.id) continue;
      seen.add(key);
      ids.add(row.id);
      jobs.push({ id: row.id, title: row.title, company: row.company || null });
    }
    if (jobs.length > 0) groups.push({ lane, jobs });
  }
  if (include && !ids.has(include.id)) {
    groups.unshift({ lane: null, jobs: [{ id: include.id, title: include.title, company: include.company || null }] });
  }
  return groups;
}
