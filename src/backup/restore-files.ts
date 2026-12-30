import fs from 'node:fs';
import path from 'node:path';
import { PendingSwapSchema, SwapResultSchema, type PendingSwap, type SwapResult } from './restore-plan';

/*
 * The two small files a restore leaves in the data folder (ADR 1082):
 * `restore/pending.json`, the swap the next start makes, and
 * `restore/result.json`, what the last swap did, until the person keeps the
 * restored data or undoes it. Schema names, times and counts: never a row, a
 * key or a code. Written beside their name and renamed into place.
 */

export const restoreDir = (dataDir: string) => path.join(dataDir, 'restore');
const pendingFile = (dataDir: string) => path.join(restoreDir(dataDir), 'pending.json');
const resultFile = (dataDir: string) => path.join(restoreDir(dataDir), 'result.json');

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson<T>(file: string, parse: (v: unknown) => T): T | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    return parse(JSON.parse(text));
  } catch {
    // A file that does not read as ours is never acted on; the page says so through `damagedRestoreFile`.
    return null;
  }
}

export const readPending = (dataDir: string): PendingSwap | null => readJson(pendingFile(dataDir), (v) => PendingSwapSchema.parse(v));
export const writePending = (dataDir: string, pending: PendingSwap): void => writeJson(pendingFile(dataDir), pending);
export const clearPending = (dataDir: string): void => fs.rmSync(pendingFile(dataDir), { force: true });
export const readResult = (dataDir: string): SwapResult | null => readJson(resultFile(dataDir), (v) => SwapResultSchema.parse(v));
export const writeResult = (dataDir: string, result: SwapResult): void => writeJson(resultFile(dataDir), result);
export const clearResult = (dataDir: string): void => fs.rmSync(resultFile(dataDir), { force: true });

/** A pending or result file that exists but does not read as ours: shown, never acted on. */
export function damagedRestoreFile(dataDir: string): boolean {
  return (fs.existsSync(pendingFile(dataDir)) && !readPending(dataDir)) || (fs.existsSync(resultFile(dataDir)) && !readResult(dataDir));
}
