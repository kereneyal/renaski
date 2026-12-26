/**
 * Reads candidate starter-pack boards from their vendors' public APIs and
 * judges each with `starter-packs/board-check.ts:judgeBoard`. Hand-run, never
 * CI, never the worker: it touches no database and writes only the report.
 *
 *   npm run board:check -- <candidates.json> --out <dir>
 *
 * The candidates file is `[{ name, segment, atsType, atsToken, country }]`.
 * `atsType: "ANY"` tries Greenhouse, Ashby and Lever in that order and keeps
 * the first vendor whose board exists; the report names the one it found.
 * `--catalog` instead of a file reads every Greenhouse, Ashby and Lever board
 * the catalog pins, and also writes `markets.json`: where each board's
 * postings were placed (`board-check.ts:measureMarkets`), the data behind
 * the single-board suggestions (`board-suggest.ts`).
 *
 * One request at a time, `PAUSE_MS` apart (source policy: at least 1 s), so
 * a hundred boards take a few minutes and no vendor sees a burst.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { fetchAshby } from '../fetchers/ashby';
import { fetchGreenhouse } from '../fetchers/greenhouse';
import { fetchLever } from '../fetchers/lever';
import { fetchWithRetry, HttpError } from '../http';
import { logger } from '../logger';
import { judgeBoard, measureMarkets, type BoardAnswer, type BoardMarkets, type BoardVerdict, type CandidateBoard } from '../starter-packs/board-check';
import { CATALOG } from '../starter-packs/catalog';
import { keyOf } from '../starter-packs/resolve';
import { PACK_DEFINITIONS } from '../source-catalog/registry';

const PAUSE_MS = 1_200;
const CHECKED_TYPES = ['GREENHOUSE', 'ASHBY', 'LEVER'] as const;

const CandidatesSchema = z.array(
  z.object({
    name: z.string().min(1),
    segment: z.string().min(1),
    atsType: z.enum([...CHECKED_TYPES, 'ANY']),
    atsToken: z.string().min(1),
    country: z.string().length(2).nullable(),
  }),
);

const GreenhouseBoardSchema = z.object({ name: z.string().nullable().optional() });

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A negative id: the fetchers' in-memory caches key on it, and no stored row can share it. */
let scratchId = 0;

async function read(c: CandidateBoard): Promise<BoardAnswer> {
  const company = { id: --scratchId, atsToken: c.atsToken };
  switch (c.atsType) {
    case 'GREENHOUSE': {
      const board = GreenhouseBoardSchema.parse(
        await (await fetchWithRetry(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.atsToken)}`)).json(),
      );
      await pause(PAUSE_MS);
      return { boardName: board.name ?? null, postings: await fetchGreenhouse(company) };
    }
    case 'ASHBY':
      return { boardName: null, postings: await fetchAshby(company) };
    case 'LEVER':
      return { boardName: null, postings: await fetchLever(company) };
    default:
      throw new Error(`not checked by this script: ${c.atsType}`);
  }
}

/** A board that is not there: the next vendor may have it. */
function missing(err: unknown): boolean {
  if (err instanceof HttpError) return err.status === 404 || err.status === 400;
  return err instanceof Error && err.message.includes('schema invalid');
}

async function readAny(c: CandidateBoard): Promise<{ board: CandidateBoard; answer: BoardAnswer }> {
  if (c.atsType !== 'ANY') return { board: c, answer: await read(c) };
  let last: unknown = new Error('no vendor tried');
  for (const [i, atsType] of CHECKED_TYPES.entries()) {
    if (i > 0) await pause(PAUSE_MS);
    const board = { ...c, atsType };
    try {
      return { board, answer: await read(board) };
    } catch (err) {
      if (!missing(err)) throw err;
      last = err;
    }
  }
  throw last;
}

interface Row extends CandidateBoard {
  result: BoardVerdict | { verdict: 'unverified'; reasons: ['no_board' | 'unreachable']; error: string };
  measured?: BoardMarkets;
}

/** Every catalog board this script can read, held to its pack's one country when it has one. */
function catalogCandidates(): CandidateBoard[] {
  const checked: readonly string[] = CHECKED_TYPES;
  return CATALOG.companies
    .filter((c) => checked.includes(c.atsType))
    .map((c) => {
      const countries = PACK_DEFINITIONS[c.segment]?.countries ?? [];
      return { ...c, country: countries.length === 1 ? (countries[0] ?? null) : null };
    });
}

function markdown(rows: readonly Row[], at: string): string {
  const lines = [`# Board check, ${at}`, '', '| Verdict | Segment | Company | Board | Jobs | In country | Remote in country | Identity | Reasons |', '|---|---|---|---|---:|---:|---:|---|---|'];
  for (const r of rows) {
    const v = r.result;
    const counts = 'jobs' in v ? [v.jobs, v.inCountry, v.remoteInCountry, v.identity] : ['', '', '', ''];
    lines.push(`| ${v.verdict} | ${r.segment} | ${r.name} | ${r.atsType}:${r.atsToken} | ${counts.join(' | ')} | ${v.reasons.join(', ')} |`);
  }
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const [file, flag, out] = process.argv.slice(2);
  if (!file || flag !== '--out' || !out) throw new Error('usage: board-check-once <candidates.json>|--catalog --out <dir>');
  const fromCatalog = file === '--catalog';
  const candidates: CandidateBoard[] = fromCatalog ? catalogCandidates() : CandidatesSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  const rows: Row[] = [];
  for (const [i, c] of candidates.entries()) {
    if (i > 0) await pause(PAUSE_MS);
    try {
      const { board, answer } = await readAny(c);
      rows.push({ ...board, result: judgeBoard(board, answer), measured: measureMarkets(answer.postings) });
    } catch (err) {
      rows.push({ ...c, result: { verdict: 'unverified', reasons: [missing(err) ? 'no_board' : 'unreachable'], error: err instanceof Error ? err.message : String(err) } });
    }
    logger.info({ board: `${c.atsType}:${c.atsToken}`, verdict: rows.at(-1)?.result.verdict }, 'board-check');
  }
  const at = new Date().toISOString();
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'board-check.json'), `${JSON.stringify({ checkedAt: at, rows }, null, 2)}\n`);
  await writeFile(join(out, 'board-check.md'), markdown(rows, at));
  if (fromCatalog) {
    const boards: Record<string, BoardMarkets> = {};
    for (const r of [...rows].sort((a, b) => keyOf(a.atsType, a.atsToken).localeCompare(keyOf(b.atsType, b.atsToken)))) {
      // The board is the company's own and lists postings; where it hires now is what is measured.
      const own = r.result.reasons.every((reason) => reason === 'none_in_country');
      if (r.measured !== undefined && own && r.measured.jobs > 0) boards[keyOf(r.atsType, r.atsToken)] = r.measured;
    }
    await writeFile(join(out, 'markets.json'), `${JSON.stringify({ checkedAt: at.slice(0, 10), boards }, null, 2)}\n`);
  }
  const verified = rows.filter((r) => r.result.verdict === 'verified').length;
  logger.info({ verified, unverified: rows.length - verified }, 'board-check: done');
}

main().catch((err: unknown) => {
  logger.error({ err }, 'board-check: failed');
  process.exitCode = 1;
});
