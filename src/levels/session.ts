import type { PercentileRow, PercentilesQuery } from './model';

/*
 * The last read, in this process only (ADR 1053): what the page shows after a
 * pull. Never written to the database, gone on restart.
 */

export interface LevelsResult { query: PercentilesQuery; rows: PercentileRow[]; readAt: Date; }

let last: LevelsResult | null = null;

export const setLevelsResult = (value: LevelsResult): void => { last = value; };
export const levelsResult = (): LevelsResult | null => last;
export const clearLevelsResult = (): void => { last = null; };
