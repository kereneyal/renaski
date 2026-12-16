import { chmodSync, mkdirSync, openSync, closeSync, writeSync, writeFileSync, statSync, unlinkSync, existsSync, fsyncSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { describePartial, type PartialReport } from './partial-capture';

/*
 * The one-time diagnostic's files (ADR 1062 addendum). The partial reply is a private text (a person's own
 * interview): it goes to a file only the owner can read, in a folder outside the repository, and its
 * numbers go to a second file and to the log. Nothing here touches the database, and nothing here prints
 * the text.
 */

/** True when `child` is `parent` or inside it (after resolving both). */
export function isInside(parent: string, child: string): boolean {
  const p = resolve(parent);
  const c = resolve(child);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

export type DiagnosticCheck = { ok: true; outDir: string } | { ok: false; why: string };

/** The guard a one-time paid diagnostic passes before any request: explicit consent, a folder outside the repository. */
export function checkDiagnostic(input: { confirm: string | undefined; outDir: string; repoRoot: string }): DiagnosticCheck {
  if (input.confirm !== 'one-paid-call') return { ok: false, why: 'set DEBRIEF_DIAGNOSTIC_CONFIRM=one-paid-call to allow exactly one paid request' };
  if (isInside(input.repoRoot, input.outDir)) return { ok: false, why: 'the output folder must be outside the repository' };
  return { ok: true, outDir: resolve(input.outDir) };
}

/** A folder only the owner can open, and files only the owner can read. */
function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function writePrivateFile(dir: string, name: string, content: string): string {
  ensurePrivateDir(dir);
  const file = join(dir, name);
  const fd = openSync(file, 'w', 0o600);
  try { writeSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
  chmodSync(file, 0o600);
  return file;
}

/** Overwrite a capture with zeros, then remove it. Returns false when there was no such file. */
export function wipePrivateFile(file: string): boolean {
  if (!existsSync(file)) return false;
  const size = statSync(file).size;
  writeFileSync(file, Buffer.alloc(size));
  unlinkSync(file);
  return true;
}

export interface CaptureResult {
  /** Set when a reply ended at the output limit and its partial text was kept. */
  captured: boolean;
  textFile: string | null;
  metaFile: string | null;
  report: PartialReport | null;
}

/**
 * The hook for `onPartialReply`: keeps the partial text in a private file and its numbers beside it.
 * `result()` says what happened; the text is never returned.
 */
export function partialCapture(dir: string, base: string, budget: number): { onPartialReply: (partial: string, outputTokens: number) => void; result: () => CaptureResult } {
  let out: CaptureResult = { captured: false, textFile: null, metaFile: null, report: null };
  return {
    onPartialReply: (partial, outputTokens) => {
      const report = describePartial(partial, outputTokens, budget);
      const textFile = writePrivateFile(dir, `${base}.partial.txt`, partial);
      const metaFile = writePrivateFile(dir, `${base}.partial.meta.json`, JSON.stringify(report, null, 2));
      out = { captured: true, textFile, metaFile, report };
    },
    result: () => out,
  };
}
