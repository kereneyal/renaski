import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CliPruneError, EXPECTED_CLI_ONLY, packageName, planCliPrune, reachable, resolveFrom, unexpectedCliPrune, type InstalledPackage } from './prisma-cli-prune';
import { cliOrEngineLeft, pruneCli, readInstalledPackages } from './prisma-cli-prune-io';

const pkg = (p: string, dependencies: Record<string, string> = {}, extra: Partial<InstalledPackage> = {}): InstalledPackage => ({ path: p, dependencies, ...extra });

// The shape of the real install: the app's client and its own packages, the CLI with what only it loads, one package both reach.
const INSTALL: InstalledPackage[] = [
  pkg('node_modules/@prisma/client', {}, { peerDependencies: { prisma: '*' }, peerDependenciesMeta: { prisma: { optional: true } } }),
  pkg('node_modules/pino', { 'thread-stream': '1' }),
  pkg('node_modules/thread-stream'),
  pkg('node_modules/dotenv'),
  pkg('node_modules/prisma', { '@prisma/engines': '1', '@prisma/config': '1' }),
  pkg('node_modules/@prisma/engines', { '@prisma/engines-version': '1', '@prisma/fetch-engine': '1' }),
  pkg('node_modules/@prisma/engines-version'),
  pkg('node_modules/@prisma/fetch-engine'),
  pkg('node_modules/@prisma/config', { c12: '3', effect: '3' }),
  pkg('node_modules/c12', { dotenv: '16', pathe: '2' }),
  pkg('node_modules/c12/node_modules/pathe'),
  pkg('node_modules/effect', { 'fast-check': '3' }, { optionalDependencies: { 'not-installed': '1' } }),
  pkg('node_modules/fast-check'),
];

test('prisma CLI prune: a name resolves through its own node_modules first, then each parent’s', () => {
  const have = new Set(INSTALL.map((p) => p.path));
  assert.equal(resolveFrom('node_modules/c12', 'pathe', have), 'node_modules/c12/node_modules/pathe');
  assert.equal(resolveFrom('node_modules/c12', 'dotenv', have), 'node_modules/dotenv');
  assert.equal(resolveFrom('', 'nothing', have), null);
  assert.equal(packageName('node_modules/c12/node_modules/@scope/x'), '@scope/x');
});

test('prisma CLI prune: only what the CLI alone reaches goes; a package the app also loads stays; an optional peer is not a dependency', () => {
  const plan = planCliPrune(INSTALL, ['@prisma/client', 'pino', 'dotenv', 'prisma']);
  assert.deepEqual(plan.folders, ['node_modules/@prisma/config', 'node_modules/@prisma/engines', 'node_modules/@prisma/engines-version', 'node_modules/@prisma/fetch-engine', 'node_modules/c12', 'node_modules/effect', 'node_modules/fast-check', 'node_modules/prisma']);
  assert.ok(!plan.folders.includes('node_modules/dotenv'), 'the app lists dotenv itself');
  assert.ok(!plan.folders.some((f) => f.startsWith('node_modules/@prisma/client')), 'the client stays');
  assert.ok(reachable(INSTALL, ['@prisma/client']).size === 1, "the client's optional peer on prisma does not pull the CLI in");
});

test('prisma CLI prune: refused when the CLI is missing, or when the app reaches it through another package', () => {
  assert.throws(() => planCliPrune(INSTALL.filter((p) => p.path !== 'node_modules/prisma'), ['@prisma/client']), CliPruneError);
  const needy = [...INSTALL, pkg('node_modules/uses-cli', { prisma: '6' })];
  assert.throws(() => planCliPrune(needy, ['@prisma/client', 'uses-cli', 'prisma']), /reached by the app's own dependencies/);
  // A peer that is not optional counts as a dependency.
  const peer = [...INSTALL, pkg('node_modules/peer-on-cli', {}, { peerDependencies: { prisma: '6' } })];
  assert.throws(() => planCliPrune(peer, ['peer-on-cli']), CliPruneError);
});

test('prisma CLI prune: a derived set that is not the expected one is reported both ways', () => {
  const plan = planCliPrune(INSTALL, ['@prisma/client', 'pino', 'dotenv', 'prisma']);
  assert.deepEqual(unexpectedCliPrune(plan, ['prisma', '@prisma/engines', 'something-else']).missing, ['something-else']);
  assert.ok(unexpectedCliPrune(plan, ['prisma']).extra.includes('c12'));
  assert.ok(EXPECTED_CLI_ONLY.includes('prisma') && EXPECTED_CLI_ONLY.includes('@prisma/engines') && !EXPECTED_CLI_ONLY.includes('@prisma/client'));
});

test("prisma CLI prune: this repository's own install derives exactly the expected list (a Prisma update fails here first)", () => {
  const repo = path.resolve(__dirname, '..', '..');
  if (!fs.existsSync(path.join(repo, 'node_modules', 'prisma'))) return;
  const root = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  const plan = planCliPrune(readInstalledPackages(repo), Object.keys(root.dependencies));
  assert.deepEqual(unexpectedCliPrune(plan), { extra: [], missing: [] });
});

function writeInstall(dir: string, packages: InstalledPackage[], files: Record<string, string> = {}): void {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { '@prisma/client': '6', pino: '9', dotenv: '16', prisma: '6' } }));
  for (const p of packages) {
    fs.mkdirSync(path.join(dir, p.path), { recursive: true });
    const { path: _p, ...manifest } = p;
    fs.writeFileSync(path.join(dir, p.path, 'package.json'), JSON.stringify({ name: packageName(p.path), ...manifest }));
  }
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
}

test('prisma CLI prune (on disk): removes the CLI and the other databases\' query compilers, keeps PostgreSQL\'s, and fails closed on an engine left anywhere or an unexpected set (ADR 1069, ADR 1071)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-prune-'));
  const runtime = 'node_modules/@prisma/client/runtime';
  const compilers = {
    [`${runtime}/client.js`]: 'client',
    [`${runtime}/query_compiler_fast_bg.postgresql.js`]: 'pg',
    [`${runtime}/query_compiler_fast_bg.postgresql.wasm-base64.js`]: 'pg wasm',
    [`${runtime}/query_compiler_fast_bg.mysql.js`]: 'mysql',
    [`${runtime}/query_compiler_small_bg.sqlserver.wasm-base64.mjs`]: 'sqlserver',
  };
  try {
    const ok = path.join(tmp, 'ok');
    fs.mkdirSync(ok);
    writeInstall(ok, INSTALL, {
      'node_modules/@prisma/engines/schema-engine-darwin-arm64': 'engine',
      'node_modules/prisma/libquery_engine-darwin-arm64.dylib.node': 'copy',
      ...compilers,
    });
    const expected = ['@prisma/config', '@prisma/engines', '@prisma/engines-version', '@prisma/fetch-engine', 'c12', 'effect', 'fast-check', 'prisma'];
    assert.deepEqual(readInstalledPackages(ok).map((p) => p.path).filter((p) => p.includes('c12')), ['node_modules/c12', 'node_modules/c12/node_modules/pathe']);
    const report = pruneCli(ok, expected);
    assert.equal(report.removed.length, 8);
    assert.deepEqual(report.compilers, [`${runtime}/query_compiler_fast_bg.mysql.js`, `${runtime}/query_compiler_small_bg.sqlserver.wasm-base64.mjs`]);
    assert.ok(!fs.existsSync(path.join(ok, 'node_modules', 'prisma')) && !fs.existsSync(path.join(ok, 'node_modules', '@prisma', 'engines')));
    for (const kept of ['client.js', 'query_compiler_fast_bg.postgresql.js', 'query_compiler_fast_bg.postgresql.wasm-base64.js']) assert.ok(fs.existsSync(path.join(ok, runtime, kept)), kept);
    assert.ok(fs.existsSync(path.join(ok, 'node_modules', 'dotenv')));
    assert.deepEqual(cliOrEngineLeft(ok), []);

    // Prisma 7: a query engine is no exception any more, wherever it is left.
    const engine = path.join(tmp, 'engine');
    fs.mkdirSync(engine);
    writeInstall(engine, INSTALL, { ...compilers, 'node_modules/pino/lib/libquery_engine-darwin-arm64.dylib.node': 'a query engine' });
    assert.throws(() => pruneCli(engine, expected), /still holds node_modules\/pino\/lib\/libquery_engine-darwin-arm64\.dylib\.node/);

    const stray = path.join(tmp, 'stray');
    fs.mkdirSync(stray);
    writeInstall(stray, INSTALL, { ...compilers, 'node_modules/pino/bin/schema-engine-darwin': 'a copy elsewhere' });
    assert.throws(() => pruneCli(stray, expected), /still holds node_modules\/pino\/bin\/schema-engine-darwin/);

    const noPg = path.join(tmp, 'no-pg');
    fs.mkdirSync(noPg);
    writeInstall(noPg, INSTALL, { [`${runtime}/client.js`]: 'client', [`${runtime}/query_compiler_fast_bg.mysql.js`]: 'mysql' });
    assert.throws(() => pruneCli(noPg, expected), /PostgreSQL's query compiler is missing/);

    const moved = path.join(tmp, 'moved');
    fs.mkdirSync(moved);
    writeInstall(moved, INSTALL, compilers);
    assert.throws(() => pruneCli(moved, expected.filter((n) => n !== 'effect')), /extra: effect/);
    assert.ok(fs.existsSync(path.join(moved, 'node_modules', 'prisma')), 'nothing is removed when the set is not the expected one');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
