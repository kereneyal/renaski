/**
 * Pure logic for starter packs: the one pair a catalog entry may write, its
 * board URL, and how a pack splits into "insert / already here". No DB, no
 * HTTP: a preview makes no request (`catalogEntries`).
 */

import type { DiscoverableAtsType } from '../text-utils';

/** The per-company vendors a pack may pin. */
export const RESOLVE_ORDER = [
  'GREENHOUSE',
  'ASHBY',
  'LEVER',
  'WORKABLE',
  'SMARTRECRUITERS',
  'RECRUITEE',
  'BREEZY',
  'BAMBOOHR',
  'PINPOINT',
  'RIPPLING',
  'PERSONIO',
  'TEAMTAILOR',
] as const satisfies readonly DiscoverableAtsType[];

/** Adding a vendor to `DiscoverableAtsType` without adding it to the chain
 *  makes this alias non-`never` and fails the build. */
type AssertNever<T extends never> = T;
export type UncoveredVendor = AssertNever<
  Exclude<DiscoverableAtsType, (typeof RESOLVE_ORDER)[number]>
>;

/** A board is only accepted as this company's when it holds at least one job —
 *  SmartRecruiters answers 200 with an empty list for any slug (ADR 0017). */
export const MIN_JOBS_TO_ACCEPT = 1;

export interface ResolveTarget {
  name: string;
  segment: string;
  atsType: DiscoverableAtsType;
  atsToken: string;
}

export interface ResolveAttempt {
  atsType: DiscoverableAtsType;
  atsToken: string;
}

/**
 * The one pair a pick may write: the catalog's own board for that entry
 * (ADR 0017). The browser round-trips the pair it saw in the preview, so it is
 * not trusted input; a slug guessed from the company's name is never written,
 * because a board that answers under a guessed slug may be someone else's.
 */
export function allowedAttempt(
  target: ResolveTarget,
  atsType: string,
  atsToken: string,
): ResolveAttempt | null {
  return target.atsType === atsType && target.atsToken === atsToken
    ? { atsType: target.atsType, atsToken: target.atsToken }
    : null;
}

export function keyOf(atsType: string, atsToken: string): string {
  return `${atsType}:${atsToken}`;
}

/** Public board URL for a resolved pair — stored as the company's careerUrl. */
export function boardUrl(atsType: DiscoverableAtsType, atsToken: string): string {
  const t = encodeURIComponent(atsToken);
  switch (atsType) {
    case 'GREENHOUSE':
      return `https://job-boards.greenhouse.io/${t}`;
    case 'ASHBY':
      return `https://jobs.ashbyhq.com/${t}`;
    case 'LEVER':
      return `https://jobs.lever.co/${t}`;
    case 'WORKABLE':
      return `https://apply.workable.com/${t}/`;
    case 'SMARTRECRUITERS':
      return `https://careers.smartrecruiters.com/${t}`;
    case 'RECRUITEE':
      return `https://${t}.recruitee.com/`;
    case 'BREEZY':
      return `https://${t}.breezy.hr/`;
    case 'BAMBOOHR':
      return `https://${t}.bamboohr.com/careers`;
    case 'PINPOINT':
      return `https://${t}.pinpointhq.com/`;
    case 'RIPPLING':
      return `https://ats.rippling.com/${t}/jobs`;
    case 'PERSONIO':
      return `https://${t}.jobs.personio.de/`;
    case 'TEAMTAILOR':
      return `https://${t}.teamtailor.com/`;
  }
}

export interface ResolvedEntry extends ResolveTarget {
  boardUrl: string;
}

export interface PackPreview {
  toAdd: ResolvedEntry[];
  alreadyAdded: ResolvedEntry[];
}

/**
 * A pack's boards as the catalog pins them, with no request made. Every one
 * was verified before it joined the catalog (`board-check.ts`), so the
 * preview costs nothing however large the pack; whether a board still answers
 * is the first fetch's question, and source health (ADR 0019) reports one
 * that stopped.
 */
export function catalogEntries(targets: readonly ResolveTarget[]): ResolvedEntry[] {
  return targets.map((t) => ({ ...t, boardUrl: boardUrl(t.atsType, t.atsToken) }));
}

/** Splits a pack's boards against the boards already in the database. */
export function buildPreview(
  resolved: readonly ResolvedEntry[],
  existingKeys: ReadonlySet<string>,
): PackPreview {
  const toAdd: ResolvedEntry[] = [];
  const alreadyAdded: ResolvedEntry[] = [];
  const seen = new Set(existingKeys);

  for (const entry of resolved) {
    const key = keyOf(entry.atsType, entry.atsToken);
    if (seen.has(key)) {
      alreadyAdded.push(entry);
    } else {
      // A pack can only ever add a board once, even if two names resolve to
      // the same slug — the DB unique index would reject the second anyway.
      seen.add(key);
      toAdd.push(entry);
    }
  }

  return { toAdd, alreadyAdded };
}
