import fs from 'node:fs';
import path from 'node:path';
import { typeScriptToolchain } from './rules';

/*
 * Removes the TypeScript compiler from a production install before it is staged. `typescript` arrives only as
 * @prisma/client's optional peer (the repository's devDependency satisfies it, so npm counts it as production), and
 * with it the native `@typescript/typescript-<platform>` package for the build's CPU — whether npm installs that one
 * depends on npm's version. Nothing the app runs loads either. Every path `rules.ts:typeScriptToolchain` names goes,
 * and then the whole install is read again: none may be left, by the same rule the stage and the gate refuse it with.
 */

class TypeScriptPruneError extends Error {}

/** Every path under `<dir>/node_modules` the forbidden rules call the TypeScript compiler, without descending into one. */
export function typeScriptLeft(dir: string): string[] {
  const left: string[] = [];
  const visit = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = `${rel}/${e.name}`;
      if (typeScriptToolchain(name)) left.push(name);
      else if (e.isDirectory() && !e.isSymbolicLink()) visit(name);
    }
  };
  if (fs.existsSync(path.join(dir, 'node_modules'))) visit('node_modules');
  return left.sort();
}

function sizeOf(p: string): number {
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((n, e) => n + sizeOf(path.join(p, e)), 0);
}

export interface TypeScriptPruneReport {
  removed: string[];
  bytes: number;
}

/** Removes the TypeScript compiler from the install in `dir` (which holds node_modules); refuses if any of it is left. */
export function pruneTypeScript(dir: string): TypeScriptPruneReport {
  const removed = typeScriptLeft(dir);
  let bytes = 0;
  for (const rel of removed) {
    const abs = path.join(dir, rel);
    bytes += sizeOf(abs);
    fs.rmSync(abs, { recursive: true, force: true });
  }
  // A scope folder the native packages emptied goes too, so nothing names TypeScript any more.
  for (const scope of new Set(removed.map((rel) => rel.match(/^((?:.*\/)?node_modules\/@typescript)\//)?.[1]).filter((s): s is string => Boolean(s)))) {
    const abs = path.join(dir, scope);
    if (fs.existsSync(abs) && fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
  }
  const left = typeScriptLeft(dir);
  if (left.length > 0) throw new TypeScriptPruneError(`after the TypeScript compiler was removed the install still holds ${left[0]}${left.length > 1 ? ` and ${left.length - 1} more` : ''}`);
  return { removed, bytes };
}
