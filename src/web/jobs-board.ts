import type { JobStatus, Prisma } from '../generated/prisma/client';

/*
 * The jobs board (ADR 1031), pure: one column per job status, the moves a
 * card may make from where it stands, and the filters a board link carries.
 * Every move is a status change on this machine; nothing here applies,
 * sends or contacts anyone.
 */

/** Benchmark / compensation sync source: open jobs used for comp benchmarks, excluded from role matches. */
export const MARKET_COMP_SOURCE = { atsType: 'IMPORT', atsToken: 'comp-sync' } as const;

/** Columns in the order a job travels; Dismissed only when asked for. */
export const BOARD_COLUMNS = ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'DISMISSED'] as const satisfies readonly JobStatus[];
/** Cards a column draws; the rest are counted and linked to the jobs list. */
export const BOARD_COLUMN_LIMIT = 50;
const MAX_QUERY_CHARS = 100;

/**
 * Where a card may go from each column. Applied goes nowhere from here: an
 * application is recorded on the job page, where the resume it went with is
 * picked, and an applied job never goes back. A dismissed one comes back as
 * Saved, which no re-score moves and the clean-up keeps.
 */
const MOVES: Record<JobStatus, readonly JobStatus[]> = {
  NEW: ['SAVED', 'DISMISSED'],
  ALERTED: ['SAVED', 'DISMISSED'],
  SAVED: ['DISMISSED'],
  APPLIED: [],
  DISMISSED: ['SAVED'],
};

export function boardMoves(from: JobStatus): readonly JobStatus[] {
  return MOVES[from];
}

/** A move the board takes: one it offers, from the status the page was drawn with. */
export function canMove(from: JobStatus, to: JobStatus): boolean {
  return MOVES[from]?.includes(to) ?? false;
}

export interface BoardFilters {
  /** Words in the title or the company. */
  q: string;
  /** The fit floor; null shows unscored jobs too. */
  minFit: number | null;
  /** Show the Dismissed column. */
  dismissed: boolean;
  /** Only jobs on the applications board (a stage set). */
  tracked: boolean;
}

type Raw = string | undefined;

/** The query string as filters; anything out of shape is dropped. */
export function parseBoardFilters(query: { q?: Raw; fit?: Raw; dismissed?: Raw; tracked?: Raw }): BoardFilters {
  const fit = query.fit !== undefined && /^\d{1,3}$/.test(query.fit) ? Number(query.fit) : null;
  return {
    q: (query.q ?? '').trim().slice(0, MAX_QUERY_CHARS),
    minFit: fit !== null && fit > 0 && fit <= 100 ? fit : null,
    dismissed: query.dismissed === '1',
    tracked: query.tracked === '1',
  };
}

export function boardColumns(filters: BoardFilters): JobStatus[] {
  return BOARD_COLUMNS.filter((s) => s !== 'DISMISSED' || filters.dismissed);
}

/** The board's address with these filters; the defaults stay out of it. */
export function boardHref(filters: BoardFilters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.minFit !== null) params.set('fit', String(filters.minFit));
  if (filters.dismissed) params.set('dismissed', '1');
  if (filters.tracked) params.set('tracked', '1');
  const s = params.toString();
  return s ? `/board?${s}` : '/board';
}

/** The Prisma filter for one column (a plain object, so it stays testable). */
export function boardWhere(
  status: JobStatus,
  filters: BoardFilters,
  profileId: number | null = null,
  minFitScore = 0,
) {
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
