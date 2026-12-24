import type { JobStatus, Prisma } from '../generated/prisma/client';

/*
 * The jobs board (ADR 1031), pure: one column per job status, the moves a
 * card may make from where it stands, and the filters a board link carries.
 * Every move is a status change on this machine; nothing here applies,
 * sends or contacts anyone.
 */

/** Benchmark / compensation sync source: open jobs used for comp benchmarks, excluded from role matches. */
export const MARKET_COMP_SOURCE = { atsType: 'IMPORT', atsToken: 'comp-sync' } as const;

/**
 * Columns in the order a job travels. After Applied the board shows summary
 * statuses only, each read off the applications board's stage (ADR 1031
 * addendum): Final stage (the step before the offer), Offer, and the three
 * ends. The internal steps (screen, interviews, assignment…) stay on
 * /applications; the board shows them as "Applied". Both read one field,
 * `Job.pipelineStage`, so the two boards cannot disagree.
 */
export const BOARD_COLUMNS = ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'FINAL', 'OFFER', 'NO_RESPONSE', 'REJECTED', 'WITHDRAWN', 'DISMISSED'] as const;
export type BoardColumnKey = (typeof BOARD_COLUMNS)[number];
/** The columns of an applied job: its status is APPLIED, its stage says which. */
export const APPLIED_COLUMNS = ['APPLIED', 'FINAL', 'OFFER', 'NO_RESPONSE', 'REJECTED', 'WITHDRAWN'] as const satisfies readonly BoardColumnKey[];
export type AppliedColumn = (typeof APPLIED_COLUMNS)[number];
/** Ended applications: shown when asked for, like Dismissed. */
const ENDED_COLUMNS: readonly BoardColumnKey[] = ['NO_RESPONSE', 'REJECTED', 'WITHDRAWN'];
/** The fixed exits of the applications board (stage-config.ts), one column each. "Closed / ghosted" is No response. */
const END_STAGE: Record<'NO_RESPONSE' | 'REJECTED' | 'WITHDRAWN', string> = { NO_RESPONSE: 'ghosted', REJECTED: 'rejected', WITHDRAWN: 'withdrawn' };
const OFFER_KEY = 'offer';
/** Cards a column draws; the rest are counted and linked to the jobs list. */
export const BOARD_COLUMN_LIMIT = 50;
const MAX_QUERY_CHARS = 100;

export function isAppliedColumn(column: BoardColumnKey): column is AppliedColumn {
  return (APPLIED_COLUMNS as readonly string[]).includes(column);
}

/** The JobStatus a column holds. */
export function columnStatus(column: BoardColumnKey): JobStatus {
  return isAppliedColumn(column) ? 'APPLIED' : column;
}

/**
 * Which work stages (the person's own order, `parseStageConfig` keys) the
 * summary columns stand for: Offer is the offer stage and any after it, Final
 * stage the one right before it; with no offer stage, Final stage is the last.
 */
export function summaryStages(work: readonly string[]): { final: string | null; offer: string[] } {
  const at = work.indexOf(OFFER_KEY);
  if (at < 0) return { final: work.at(-1) ?? null, offer: [] };
  return { final: at > 0 ? work[at - 1]! : null, offer: work.slice(at) };
}

/** The stages one applied column holds (Applied: every stage the others do not). */
function stagesOf(column: Exclude<AppliedColumn, 'APPLIED'>, work: readonly string[]): string[] {
  const { final, offer } = summaryStages(work);
  if (column === 'FINAL') return final ? [final] : [];
  if (column === 'OFFER') return offer;
  return [END_STAGE[column]];
}

/** The applied column a stage shows under; a step before applying, or none, is Applied. */
export function appliedColumnOf(stage: string | null, work: readonly string[]): AppliedColumn {
  if (stage === null) return 'APPLIED';
  for (const column of ['FINAL', 'OFFER', 'NO_RESPONSE', 'REJECTED', 'WITHDRAWN'] as const) {
    if (stagesOf(column, work).includes(stage)) return column;
  }
  return 'APPLIED';
}

/** The stage a move into an applied column writes; null when the person's stages have no such step. */
export function stageForColumn(column: AppliedColumn, work: readonly string[]): string | null {
  if (column === 'APPLIED') return 'applied';
  return stagesOf(column, work)[0] ?? null;
}

/**
 * Where a card may go from each column. Applied is never reached from a
 * column before it: an application is recorded on the job page, where the
 * resume it went with is picked. Inside the applied columns a card moves
 * freely, so an end such as No response can be taken back. A dismissed job
 * comes back as Saved, which no re-score moves and the clean-up keeps.
 */
const MOVES: Record<Exclude<BoardColumnKey, AppliedColumn>, readonly BoardColumnKey[]> = {
  NEW: ['SAVED', 'DISMISSED'],
  ALERTED: ['SAVED', 'DISMISSED'],
  SAVED: ['DISMISSED'],
  DISMISSED: ['SAVED'],
};

export function boardMoves(from: BoardColumnKey, work: readonly string[] = DEFAULT_WORK_KEYS): readonly BoardColumnKey[] {
  if (!isAppliedColumn(from)) return MOVES[from];
  return APPLIED_COLUMNS.filter((to) => to !== from && stageForColumn(to, work) !== null);
}

/** A move the board takes: one it offers, from the column the page was drawn with. */
export function canMove(from: BoardColumnKey, to: BoardColumnKey, work: readonly string[] = DEFAULT_WORK_KEYS): boolean {
  return boardMoves(from, work).includes(to);
}

/** The default work stages' keys (stage-config.ts), for callers that hold no stored list. */
const DEFAULT_WORK_KEYS: readonly string[] = ['screen', 'interviewing', 'assignment', 'references', 'offer'];

export interface BoardFilters {
  /** Words in the title or the company. */
  q: string;
  /** The fit floor; null shows unscored jobs too. */
  minFit: number | null;
  /** Show the Dismissed column. */
  dismissed: boolean;
  /** Only jobs on the applications board (a stage set). */
  tracked: boolean;
  /** Show the ended applications: No response, Rejected, Withdrawn. */
  ended: boolean;
}

type Raw = string | undefined;

/** The query string as filters; anything out of shape is dropped. */
export function parseBoardFilters(query: { q?: Raw; fit?: Raw; dismissed?: Raw; tracked?: Raw; ended?: Raw }): BoardFilters {
  const fit = query.fit !== undefined && /^\d{1,3}$/.test(query.fit) ? Number(query.fit) : null;
  return {
    q: (query.q ?? '').trim().slice(0, MAX_QUERY_CHARS),
    minFit: fit !== null && fit > 0 && fit <= 100 ? fit : null,
    dismissed: query.dismissed === '1',
    tracked: query.tracked === '1',
    ended: query.ended === '1',
  };
}

/** The columns drawn: Dismissed and the ends only when asked for, and no column the person's stages lack. */
export function boardColumns(filters: BoardFilters, work: readonly string[] = DEFAULT_WORK_KEYS): BoardColumnKey[] {
  return BOARD_COLUMNS.filter((c) => {
    if (c === 'DISMISSED') return filters.dismissed;
    if (ENDED_COLUMNS.includes(c)) return filters.ended;
    return !isAppliedColumn(c) || stageForColumn(c, work) !== null;
  });
}

/** The board's address with these filters; the defaults stay out of it. */
export function boardHref(filters: BoardFilters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.minFit !== null) params.set('fit', String(filters.minFit));
  if (filters.dismissed) params.set('dismissed', '1');
  if (filters.tracked) params.set('tracked', '1');
  if (filters.ended) params.set('ended', '1');
  const s = params.toString();
  return s ? `/board?${s}` : '/board';
}

/** The Prisma filter for one column (a plain object, so it stays testable). */
export function boardWhere(
  column: BoardColumnKey,
  filters: BoardFilters,
  profileId: number | null = null,
  minFitScore = 0,
  work: readonly string[] = DEFAULT_WORK_KEYS,
) {
  const status = columnStatus(column);
  const stageFilter: Prisma.JobWhereInput[] = !isAppliedColumn(column)
    ? []
    : column === 'APPLIED'
      ? [{ OR: [{ pipelineStage: null }, { pipelineStage: { notIn: (['FINAL', 'OFFER', 'NO_RESPONSE', 'REJECTED', 'WITHDRAWN'] as const).flatMap((c) => stagesOf(c, work)) } }] }]
      : [{ pipelineStage: { in: stagesOf(column, work) } }];
  const marketComp = { company: MARKET_COMP_SOURCE } satisfies Prisma.JobWhereInput;
  const newRelevance: Prisma.JobWhereInput[] = status === 'NEW'
    ? [
        { NOT: marketComp },
        ...(filters.minFit === null
          ? profileId !== null
            ? [{ scores: { some: { profileId, fitScore: { gte: minFitScore > 0 ? minFitScore : 1 } } } }]
            : [{ fitScore: { not: null } }]
          : []),
      ]
    : [];

  return {
    status,
    // One card for one job (#97's follow-up): a copy stays stored and is hidden while its original stands.
    AND: [
      { OR: [{ crossListedOfJobId: null }, { crossListedOf: { status: 'DISMISSED' as const } }] },
      ...newRelevance,
      ...stageFilter,
    ],
    ...(filters.minFit !== null ? { fitScore: { gte: filters.minFit } } : {}),
    ...(filters.tracked ? { pipelineStage: { not: null } } : {}),
    ...(filters.q
      ? {
          OR: [
            { title: { contains: filters.q, mode: 'insensitive' as const } },
            { employer: { contains: filters.q, mode: 'insensitive' as const } },
            { company: { name: { contains: filters.q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };
}
