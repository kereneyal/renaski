import { fetchWithRetry, HttpError } from '../http';
import { levelsApiKey } from './connection';
import { failureOf, LEVELS_TIMEOUT_MS, LevelsError, parsePercentiles, percentilesRequest, type PercentileRow, type PercentilesQuery } from './model';

/*
 * The one network call of the Levels.fyi connector (ADR 1053): a read of the
 * percentiles by level, run only when the person presses the button. The host
 * is pinned in model.ts; the reply is held to its schema and never reaches a
 * model or the database.
 */

export interface LevelsIo {
  key: () => Promise<string | null>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const liveIo: LevelsIo = {
  key: levelsApiKey,
  fetch: (url, init) => fetchWithRetry(url, { timeoutMs: LEVELS_TIMEOUT_MS, init: { ...init, redirect: 'error' } }),
};

export async function fetchPercentiles(query: PercentilesQuery, io: LevelsIo = liveIo): Promise<PercentileRow[]> {
  const key = await io.key();
  if (!key) throw new LevelsError('no-key');
  const request = percentilesRequest(query, key);
  let response: Response;
  try {
    response = await io.fetch(request.url, request.init);
  } catch (error) {
    if (error instanceof HttpError) throw new LevelsError(failureOf(error.status));
    throw new LevelsError('unreachable');
  }
  if (!response.ok) throw new LevelsError(failureOf(response.status));
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new LevelsError('bad-reply');
  }
  const rows = parsePercentiles(body);
  if (!rows) throw new LevelsError('bad-reply');
  return rows;
}
