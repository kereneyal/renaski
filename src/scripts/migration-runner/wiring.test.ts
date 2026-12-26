// ADR 1068 wires the migration runner into desktop mode and nowhere else. These
// tests fail the first change that lets another path reach it, that brings
// Prisma's CLI back into the desktop path, or that lets the payload carry the
// runner's developer tools.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { selectPayload } from '../../packaging/allowlist';

const REPO = path.resolve(__dirname, '..', '..', '..');
const RUNNER_DIR = 'src/scripts/migration-runner/';
const DRILL = 'src/scripts/migration-drill.ts';
const STEP = 'src/scripts/desktop-migrate.ts';
const START = 'src/migrate-start.ts';

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist') out.push(...sourceFiles(rel));
    } else if (/\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

const FILES = [...sourceFiles('src'), ...sourceFiles('desktop/src'), ...sourceFiles('desktop/scripts')];
const read = (rel: string) => readFileSync(path.join(REPO, rel), 'utf8');
// Code only: a comment may say what the code no longer does.
const code = (rel: string) => read(rel).replace(/^\s*(?:\/\/|\*|#).*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

test('only the start module, the desktop step, the payload list and the drill name the runner', () => {
  const naming = FILES.filter((f) => !f.startsWith(RUNNER_DIR) && /migration-runner/.test(read(f))).sort();
  // The drill's CI scope names the runner's folder as a path to watch, never as code to run.
  const scope = ['src/migration-drill-scope.ts', 'src/migration-drill-scope.test.ts'];
  assert.deepEqual(naming, [DRILL, START, 'src/packaging/allowlist.ts', STEP, ...scope].sort());
  for (const f of scope) assert.doesNotMatch(code(f), /(?:from|import\(|require\()\s*['"][^'"]*migration-runner/, f);
});

test('init.ts reaches the runner only through the start module, and never at its top', () => {
  const src = read('src/init.ts');
  assert.doesNotMatch(src, /^import[^\n]*migration-runner/m, 'a static import would load pg on every install');
  assert.match(src, /from '\.\/migrate-start'/);
});

test('every start runs the runner, and nothing at a start reaches Prisma\'s CLI, db push or the schema engine', () => {
  const init = code('src/init.ts');
  const apply = init.slice(init.indexOf('export async function applySchema'), init.indexOf('\n}\n', init.indexOf('export async function applySchema')));
  assert.match(apply, /'refuse'/);
  assert.match(apply, /'runner-check'/);
  assert.match(apply, /applyServerSchema\(/);
  assert.doesNotMatch(init, /runPrismaCli|prisma-cli|db push|migrate deploy|schema-engine/);
  assert.doesNotMatch(code(START), /prisma-cli|runPrismaCli|db push|migrate deploy|schema-engine|child_process/);
});

test('the start module names the policy it runs under and no CLI', () => {
  const start = read(START);
  assert.match(start, /runMigrations\(/);
  assert.match(start, /serverStopMessage\(/);
});

test('the launcher runs the migration step only in desktop mode, after the guard, before any child starts', () => {
  const src = read('src/local/launcher.ts');
  assert.equal(src.match(/desktop-migrate\.js/g)?.length, 1);
  const calls = [...src.matchAll(/await migrateDesktop\(/g)];
  assert.equal(calls.length, 1);
  const at = calls[0]!.index!;
  const block = src.lastIndexOf('if (desktopToken && !databaseOnly) {', at);
  assert.ok(block >= 0 && at - block < 600, 'inside the desktop-only block');
  const guard = src.indexOf('await guardUpgrade(', block);
  assert.ok(guard > block && guard < at, 'the guard runs first');
  assert.ok(src.indexOf("script: 'dist/index.js'") > at, 'the worker is listed after');
  assert.doesNotMatch(src, /runPrismaCli|prisma-cli/, 'the launcher never runs Prisma');
});

test('the desktop step refuses to run outside desktop mode, and writes nothing', () => {
  const env = { ...process.env, APPLYPACK_DESKTOP: '', DATABASE_URL: 'postgresql://nobody:secret-never-used@127.0.0.1:1/none', RENASKI_TEST_DATABASE: '127.0.0.1:1/none', RENASKI_EXPECTED_PENDING: '[]' };
  const run = spawnSync(process.execPath, [...process.execArgv, path.join(REPO, STEP)], { env, encoding: 'utf8', cwd: REPO });
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim().split('\n').pop() ?? ''), { ok: false, kind: 'error', code: 'not-desktop' });
  assert.doesNotMatch(run.stdout + run.stderr, /secret-never-used/);
});

test('the runner reads no application module: it stands on its own (cli.ts is the drill\'s process form of the start path, and may use it)', () => {
  const runtime = FILES.filter((f) => f.startsWith(RUNNER_DIR) && !f.endsWith('.test.ts') && !f.endsWith('/cli.ts'));
  for (const f of runtime) {
    const imports = [...read(f).matchAll(/from '([^']+)'/g)].map((m) => m[1] as string);
    const local = imports.filter((i) => i.startsWith('.') && !i.startsWith('./'));
    assert.deepEqual(local, [], `${f} imports ${local.join(', ')}`);
  }
});

test('only the runner, the drill, the test-isolation probes and the adapter settings import pg in this repository', () => {
  // Since Prisma 7 (ADR 1071) the app reaches pg through @prisma/adapter-pg;
  // db-adapter.ts imports only pg's PoolConfig type, to shape that pool.
  const importers = FILES.filter((f) => !f.endsWith('wiring.test.ts') && /from 'pg'|require\('pg'\)|from "pg"/.test(read(f))).sort();
  // src/isolation/ asks a throwaway database what it is before a test writes to it (ADR 1077); never in a payload.
  assert.deepEqual(importers, [`${RUNNER_DIR}runner.ts`, DRILL, 'src/db-adapter.ts', 'src/isolation/admin.ts', 'src/isolation/probe.ts'].sort());
  assert.match(read('src/db-adapter.ts'), /^import type \{ PoolConfig \} from 'pg';$/m);
});

test('pg is a runtime dependency at the very version the payload already carried', () => {
  const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string; dev?: boolean }> };
  assert.equal(pkg.devDependencies?.pg, undefined);
  assert.equal(pkg.dependencies?.pg, lock.packages['node_modules/pg']?.version);
  assert.notEqual(lock.packages['node_modules/pg']?.dev, true);
  assert.equal(pkg.dependencies?.['@types/pg'], undefined);
});

test('the desktop payload carries the step and the runner, and leaves the runner CLI, its data and the drill out', () => {
  const shipped = ['dist/scripts/desktop-migrate.js', 'dist/scripts/migration-runner/plan.js', 'dist/scripts/migration-runner/runner.js'];
  const kept = [
    'dist/scripts/migration-runner/cli.js',
    'dist/scripts/migration-runner/addition-order.json',
    'dist/scripts/migration-runner/plan.test.js',
    'dist/scripts/migration-runner/wiring.test.js',
    'dist/scripts/migration-drill.js',
  ];
  const sources = FILES.filter((f) => f.startsWith(RUNNER_DIR) || f === DRILL || f === STEP);
  const selection = selectPayload([
    ...[...shipped, ...kept].map((p) => ({ path: p, origin: 'build' as const })),
    ...sources.map((p) => ({ path: p, origin: 'git' as const })),
  ]);
  assert.deepEqual(selection.included, [...shipped].sort());
  assert.deepEqual(selection.wrongOrigin, []);
});

test('the Dockerfile and compose start through init (the runner), never through the Prisma CLI', () => {
  const dockerfile = read('Dockerfile');
  const compose = read('docker-compose.yml');
  for (const text of [dockerfile, compose]) {
    assert.doesNotMatch(text, /migrate deploy|db push/);
  }
  assert.doesNotMatch(dockerfile, /CMD[^\n]*prisma/);
  assert.match(dockerfile, /CMD \["node", "dist\/index\.js"\]/);
});

test('the npm start path runs no Prisma command: the worker applies through the runner', () => {
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  assert.doesNotMatch(pkg.scripts.start ?? '', /prisma/);
  assert.doesNotMatch(code('src/local/launcher.ts'), /prisma|migrate deploy/);
});
