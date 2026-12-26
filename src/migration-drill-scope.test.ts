import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { MIGRATION_DRILL_PATHS, drillNeeded, guardedByDrill } from './migration-drill-scope';

const ROOT = join(__dirname, '..');
const ENTRY_POINTS = ['src/scripts/migration-drill.ts', 'src/scripts/migration-runner/cli.ts'];
const IMPORT_RE = /(?:from|import\()\s*['"](\.[^'"]+)['"]/g;

/** Every repository file the drill reaches through a relative import. */
function closure(): string[] {
  const seen = new Set<string>();
  const queue = [...ENTRY_POINTS];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(join(ROOT, file), 'utf8');
    for (const m of text.matchAll(IMPORT_RE)) {
      const base = normalize(join(dirname(file), m[1] as string)).replace(/\.js$/, '');
      const hit = [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base].find((c) => existsSync(join(ROOT, c)) && c.match(/\.(ts|tsx|json)$/));
      if (hit) queue.push(relative('.', hit));
    }
  }
  return [...seen].sort();
}

test('every file the migration drill reaches is guarded', () => {
  const reached = closure();
  assert.ok(reached.length > 10, `walked ${reached.length} files`);
  assert.deepEqual(reached.filter((f) => !guardedByDrill(f)), []);
});

test('a change to the schema, the runner or the lockfile runs the drill', () => {
  for (const f of ['prisma/schema.prisma', 'prisma/migrations/20270101_x/migration.sql', 'src/scripts/migration-runner/plan.ts', 'package-lock.json', 'src/local/postgres.ts', '.github/workflows/test.yml']) {
    assert.equal(drillNeeded([f]), true, f);
  }
});

test('a change elsewhere skips it, and an unknown change never does', () => {
  assert.equal(drillNeeded(['src/web/pages/today.tsx', 'docs/writing-guide.md']), false);
  assert.equal(drillNeeded(['src/web/pages/today.tsx', 'prisma/schema.prisma']), true);
  assert.equal(drillNeeded(null), true);
});

test('a folder rule does not match a sibling that only shares its prefix', () => {
  assert.equal(guardedByDrill('src/localise.ts'), false);
  assert.equal(guardedByDrill('src/local/launcher.ts'), true);
});

test('every guarded path exists, so a rename cannot leave the list stale', () => {
  assert.deepEqual(MIGRATION_DRILL_PATHS.filter((p) => !existsSync(join(ROOT, p))), []);
});
