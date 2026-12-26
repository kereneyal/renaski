/*
 * Prints `run=true` or `run=false` for the CI step that decides whether the
 * migration runner drill runs on a pull request (src/migration-drill-scope.ts).
 * Reads the changed paths, one a line, from stdin; an empty or unreadable
 * list prints `run=true`.
 */
import { readFileSync } from 'node:fs';
import { drillNeeded } from '../migration-drill-scope';

let files: string[] | null;
try {
  files = readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  if (files.length === 0) files = null;
} catch {
  files = null;
}
process.stdout.write(`run=${drillNeeded(files)}\n`);
