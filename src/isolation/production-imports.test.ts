import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// A live server never carries the code that writes synthetic fixtures (ADR 1077):
// the import graph of every process an install runs is walked from its entry
// point, and none of them reaches the smoke, its fixtures, a drill, the
// disposable-database harness or the isolation probes.

const SRC = path.resolve(__dirname, '..');
// With the least each walk must find, so a broken walk cannot pass by finding nothing. The launcher and the
// desktop migration are small on purpose: they never import config.ts or the database client.
const ENTRY_POINTS: Record<string, number> = { 'index.ts': 50, 'web/server.ts': 200, 'init.ts': 20, 'local/launcher.ts': 5, 'scripts/desktop-migrate.ts': 3 };
const FORBIDDEN = [/^isolation\//, /^scripts\/route-smoke\.ts$/, /^scripts\/smoke-fixtures\.ts$/, /^scripts\/[a-z-]+-drill\.ts$/, /^scripts\/disposable-db\.ts$/, /^scripts\/(drill|measure|smoke)-guard\.ts$/, /\.test\.ts$/];
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]|(?:^|\n)\s*import\s+['"](\.[^'"]+)['"]|(?:require|import)\(\s*['"](\.[^'"]+)['"]\s*\)/g;

function resolveLocal(fromFile: string, spec: string): string | null {
  const base = path.resolve(path.dirname(fromFile), spec.replace(/\.js$/, ''));
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (candidate.startsWith(SRC) && existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  }
  return null;
}

function reachable(entry: string): Map<string, string> {
  const seen = new Map<string, string>(); // file -> who imported it
  const queue = [path.join(SRC, entry)];
  seen.set(queue[0]!, '(entry)');
  while (queue.length > 0) {
    const file = queue.shift()!;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      const target = resolveLocal(file, spec);
      if (target && !seen.has(target)) {
        seen.set(target, path.relative(SRC, file));
        queue.push(target);
      }
    }
  }
  return seen;
}

describe('no process of an install can write synthetic fixtures', () => {
  for (const [entry, least] of Object.entries(ENTRY_POINTS)) {
    it(entry, () => {
      assert.ok(existsSync(path.join(SRC, entry)), `${entry} is listed but does not exist`);
      const graph = reachable(entry);
      assert.ok(graph.size >= least, `${entry}: the walk found ${graph.size} files, fewer than ${least}: not the real graph`);
      const bad = [...graph].map(([f, by]) => [path.relative(SRC, f).split(path.sep).join('/'), by] as const).filter(([f]) => FORBIDDEN.some((re) => re.test(f)));
      assert.deepEqual(bad, [], `${entry} reaches test-only code: ${bad.map(([f, by]) => `${f} (from ${by})`).join(', ')}`);
    });
  }
});
