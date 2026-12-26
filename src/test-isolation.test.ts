import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordEvent } from './audit/store';
import { newPrismaClient } from './db-client';
import { loadEnvironment } from './local/environment';
import { execNode, fileStore, sealedStore } from './secrets/store';
import {
  enforceTestIsolation,
  inProductionDataDir,
  launcherIsolationProblem,
  NO_TEST_DATABASE_URL,
  productionDataDirs,
  TEST_DATABASE_ENV,
  TEST_ISOLATION_ENV,
  testDatabaseProblem,
  TestIsolationError,
  testIsolationActive,
} from './test-isolation';

const ROOT = path.resolve(__dirname, '..');
const HOME = '/Users/synth';
const declared = (text: string): NodeJS.ProcessEnv => ({ [TEST_DATABASE_ENV]: text });

/** A breach marks the process failed; a test that provokes one on purpose undoes the mark. */
function expectBreach(fn: () => unknown): void {
  const before = process.exitCode;
  assert.throws(fn, TestIsolationError);
  assert.equal(process.exitCode, 1);
  process.exitCode = before;
}
async function expectBreachAsync(fn: () => Promise<unknown>): Promise<void> {
  const before = process.exitCode;
  await assert.rejects(fn, TestIsolationError);
  assert.equal(process.exitCode, 1);
  process.exitCode = before;
}

function scratch(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'renaski-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A child Node process with only these variables, the way a test bootstrap or a test file would run. */
function child(code: string, env: NodeJS.ProcessEnv, imports: string[] = []) {
  return spawnSync(process.execPath, ['--import', 'tsx', ...imports.flatMap((i) => ['--import', i]), '-e', code], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('isolation is on in every test runner process and under the bootstrap, and off otherwise', () => {
  assert.equal(testIsolationActive({ NODE_TEST_CONTEXT: 'child-v8' }), true);
  assert.equal(testIsolationActive({ [TEST_ISOLATION_ENV]: '1' }), true);
  assert.equal(testIsolationActive({}), false);
  assert.equal(testIsolationActive({ [TEST_ISOLATION_ENV]: '0' }), false);
  // This very file runs under it.
  assert.equal(testIsolationActive(process.env), true);
});

test('a production-looking DATABASE_URL is refused, even when declared', () => {
  const refused: [string, NodeJS.ProcessEnv, RegExp][] = [
    ['postgresql://applypack:x@127.0.0.1:5434/renaski_test', declared('127.0.0.1:5434/renaski_test'), /built-in Renaski database/],
    ['postgresql://u:x@localhost:5434/renaski_test', declared('localhost:5434/renaski_test'), /built-in Renaski database/],
    ['postgresql://u:x@[::1]:5434/renaski_test', declared('[::1]:5434/renaski_test'), /built-in Renaski database/],
    ['postgresql://u:x@127.0.0.1:5432/postgres', declared('127.0.0.1:5432/postgres'), /production database name/],
    ['postgresql://u:x@localhost:5432/applypack', declared('localhost:5432/applypack'), /production database name/],
    ['postgresql://u:x@postgres:5432/jobhunter', declared('postgres:5432/jobhunter'), /production database name/],
    [`postgresql://u:x@localhost:5432/t?host=${encodeURIComponent(`${HOME}/Library/Application Support/Renaski/postgres`)}`, declared('localhost:5432/t'), /real Renaski data folder/],
    ['postgresql://u:x@localhost:5432/renaski_test', {}, /not declared as a test database/],
    ['postgresql://u:x@localhost:5432/renaski_test', declared('localhost:5432/other'), /not the declared test database/],
    ['mysql://u:x@localhost:3306/t', declared('localhost:3306/t'), /not a postgres URL/],
    [NO_TEST_DATABASE_URL, {}, /no test database was declared/],
  ];
  for (const [url, env, why] of refused) {
    const problem = testDatabaseProblem(url, env, 'darwin', HOME);
    assert.match(problem ?? '', why, url);
    assert.doesNotMatch(problem ?? '', /:x@/, 'the reason never carries the URL');
  }
});

test('a declared throwaway test database is accepted', () => {
  assert.equal(testDatabaseProblem('postgresql://ci:ci@localhost:5432/ci', declared('localhost:5432/ci'), 'linux', '/home/runner'), null);
  assert.equal(testDatabaseProblem('postgresql://t:t@127.0.0.1:55432/renaski_test_x', declared('127.0.0.1:55432/renaski_test_x'), 'darwin', HOME), null);
});

test('the real data folders of every install are known, on every system, without reading them', () => {
  assert.deepEqual(productionDataDirs('darwin', {}, HOME), [
    `${HOME}/Library/Application Support/Renaski`,
    `${HOME}/Library/Application Support/Renaski Desktop`,
    `${HOME}/Library/Application Support/Renaski Desktop Dev`,
  ]);
  assert.ok(inProductionDataDir(`${HOME}/Library/Application Support/Renaski/secrets.json`, 'darwin', {}, HOME));
  assert.ok(inProductionDataDir(`${HOME}/library/application support/renaski desktop/secrets.sealed.json`, 'darwin', {}, HOME), 'case-insensitive on macOS');
  assert.ok(!inProductionDataDir(`${HOME}/Library/Application Support/Renaski-test/secrets.json`, 'darwin', {}, HOME), 'a sibling is not inside');
  assert.ok(!inProductionDataDir('/tmp/renaski-isolation-x/secrets.json', 'darwin', {}, HOME));
  const win = { APPDATA: 'C:\\Users\\Synth\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Synth\\AppData\\Local' };
  assert.ok(inProductionDataDir('C:\\Users\\Synth\\AppData\\Roaming\\Renaski\\secrets.json', 'win32', win, 'C:\\Users\\Synth'));
  assert.ok(inProductionDataDir('c:\\users\\synth\\appdata\\local\\renaski desktop\\secret-key.json', 'win32', win, 'C:\\Users\\Synth'));
  assert.ok(productionDataDirs('linux', {}, '/home/synth').length >= 1);
});

test('the bootstrap: isolation on, memory store forced, any other store or a production database refused', () => {
  const env: NodeJS.ProcessEnv = {};
  enforceTestIsolation(env, 'darwin', HOME);
  assert.equal(env[TEST_ISOLATION_ENV], '1');
  assert.equal(env.APPLYPACK_SECRET_STORE, 'memory');
  for (const store of ['keychain', 'file', 'sealed', 'KEYCHAIN']) {
    expectBreach(() => enforceTestIsolation({ APPLYPACK_SECRET_STORE: store }, 'darwin', HOME));
  }
  expectBreach(() => enforceTestIsolation({ DATABASE_URL: 'postgresql://u:x@127.0.0.1:5434/postgres' }, 'darwin', HOME));
  expectBreach(() => enforceTestIsolation({ DATABASE_URL: 'postgresql://u:x@localhost:5432/renaski_test' }, 'darwin', HOME));
  const ok: NodeJS.ProcessEnv = { DATABASE_URL: 'postgresql://ci:ci@localhost:5432/ci', ...declared('localhost:5432/ci') };
  assert.doesNotThrow(() => enforceTestIsolation(ok, 'linux', '/home/runner'));
});

test('npm test loads the bootstrap, which refuses a production database before any test runs', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.match(pkg.scripts.test!, /^tsx --import \.\/src\/test-isolation-bootstrap\.mjs --test /);
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'scripts', 'test-changed.ts'), 'utf8'), /'--import', '\.\/src\/test-isolation-bootstrap\.mjs', '--test'/);
  assert.match(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'), /RENASKI_TEST_DATABASE: localhost:5432\/smoke/);

  const boot = ['./src/test-isolation-bootstrap.mjs'];
  const probe = "process.stdout.write('started:' + process.env.APPLYPACK_SECRET_STORE)";
  for (const url of ['postgresql://u:x@127.0.0.1:5434/postgres', 'postgresql://u:x@localhost:5432/applypack', 'postgresql://u:x@localhost:5432/undeclared']) {
    const run = child(probe, { HOME: '/nonexistent-home', DATABASE_URL: url }, boot);
    assert.notEqual(run.status, 0, url);
    assert.doesNotMatch(run.stdout, /started/, url);
    assert.match(run.stderr, /test isolation:/, url);
    assert.doesNotMatch(run.stderr, /u:x@/, 'never the URL');
  }
  const store = child(probe, { HOME: '/nonexistent-home', APPLYPACK_SECRET_STORE: 'keychain' }, boot);
  assert.notEqual(store.status, 0);
  assert.match(store.stderr, /memory store only/);
  // A declared test database that nothing answers at: nothing can be written, so the process starts (ADR 1077).
  const fine = child(probe, { HOME: '/nonexistent-home', DATABASE_URL: 'postgresql://t:t@127.0.0.1:1/renaski_test_x', ...declared('127.0.0.1:1/renaski_test_x') }, boot);
  assert.equal(fine.status, 0, fine.stderr);
  assert.equal(fine.stdout, 'started:memory');
});

test('config never takes a database from a data folder under isolation; outside it, the same folder would be used', (t) => {
  // A synthetic install: a db.json in a scratch data folder, naming a port nothing listens on.
  const dir = scratch(t);
  const home = scratch(t);
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ port: 63999, user: 'synthetic', password: 'synthetic-password' }));
  const probe = "const { config } = require('./src/config'); process.stdout.write(config.DATABASE_URL.includes(':63999/') ? 'FROM-DATA-FOLDER' : config.DATABASE_URL === require('./src/test-isolation').NO_TEST_DATABASE_URL ? 'NO-DATABASE' : 'OTHER')";
  const base = { HOME: home, APPLYPACK_DATA_DIR: dir };
  const isolated = child(probe, { ...base, [TEST_ISOLATION_ENV]: '1' });
  assert.equal(isolated.status, 0, isolated.stderr);
  assert.equal(isolated.stdout, 'NO-DATABASE');
  // Control: the fixture is real enough to be found when isolation is off.
  const control = child(probe, base);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(control.stdout, 'FROM-DATA-FOLDER');
});

test('no test reads .env: it could name a real database or token', (t) => {
  const file = path.join(scratch(t), '.env');
  fs.writeFileSync(file, 'ISOLATION_CANARY=from-dotenv\n');
  const isolated: NodeJS.ProcessEnv = { NODE_TEST_CONTEXT: 'child-v8' };
  loadEnvironment({ dotenvPath: file, env: isolated, platform: 'darwin', home: HOME, underLauncher: false });
  assert.equal(isolated.ISOLATION_CANARY, undefined);
  const outside: NodeJS.ProcessEnv = {};
  loadEnvironment({ dotenvPath: file, env: outside, platform: 'darwin', home: HOME, underLauncher: false });
  assert.equal(outside.ISOLATION_CANARY, 'from-dotenv');
});

test('the database client: a production URL is refused before any connection; a declared test database is accepted', async () => {
  expectBreach(() => newPrismaClient('postgresql://u:x@127.0.0.1:5434/postgres'));
  expectBreach(() => newPrismaClient('postgresql://u:x@localhost:5432/renaski_test_undeclared'));
  expectBreach(() => newPrismaClient(NO_TEST_DATABASE_URL));
  const saved = process.env[TEST_DATABASE_ENV];
  process.env[TEST_DATABASE_ENV] = '127.0.0.1:55432/renaski_test_probe';
  try {
    const client = newPrismaClient('postgresql://t:t@127.0.0.1:55432/renaski_test_probe');
    assert.equal(typeof client.$disconnect, 'function', 'made, never used');
    await client.$disconnect();
  } finally {
    if (saved === undefined) delete process.env[TEST_DATABASE_ENV];
    else process.env[TEST_DATABASE_ENV] = saved;
  }
});

test('the audit log: with no test database, a default write fails the test instead of being logged and dropped', { skip: process.env[TEST_DATABASE_ENV] ? 'a throwaway test database is declared here' : false }, async () => {
  await expectBreachAsync(() => recordEvent({ actor: 'user', action: 'notify.target.token_replaced', entityType: 'notification-target', entityId: 1 }));
  // A write to a mock is untouched.
  const rows: unknown[] = [];
  await recordEvent({ actor: 'user', action: 'notify.target.token_replaced', entityType: 'notification-target', entityId: 1 }, { event: { create: async (a: unknown) => rows.push(a) } } as never);
  assert.equal(rows.length, 1);
});

test('the Keychain and real data folders: nothing native runs, and no store opens a real install’s file', async (t) => {
  // The runner the Keychain store uses by default runs nothing here; a harmless program proves it without touching the Keychain.
  await expectBreachAsync(() => execNode('/bin/echo', ['not-run']));
  assert.match(fs.readFileSync(path.join(__dirname, 'secrets', 'store.ts'), 'utf8'), /export function keychainStore\(exec: Exec = execNode,/);
  // Paths only: these constructors read nothing, and refuse before they could.
  const real = productionDataDirs(process.platform, process.env, os.homedir())[0]!;
  expectBreach(() => fileStore(path.join(real, 'secrets.json')));
  expectBreach(() => sealedStore(path.join(real, 'secrets.sealed.json'), async () => Buffer.alloc(32), path.join(scratch(t), 'secrets.json')));
  const tmp = scratch(t);
  const own = fileStore(path.join(tmp, 'secrets.json'));
  await own.set('probe', 'synthetic');
  assert.equal(await own.get('probe'), 'synthetic', 'a store in a scratch folder still works');
});

test('the launcher under isolation: start and db never run; stop only inside the temporary folder and never a production one', () => {
  const tmp = '/var/folders/x/T';
  for (const cmd of ['start', 'db', 'something']) assert.match(launcherIsolationProblem(cmd, `${tmp}/renaski`, tmp, { [TEST_ISOLATION_ENV]: '1' }, 'darwin', HOME) ?? '', /does not run/, cmd);
  assert.equal(launcherIsolationProblem('stop', `${tmp}/renaski-scratch`, tmp, { [TEST_ISOLATION_ENV]: '1' }, 'darwin', HOME), null);
  assert.match(launcherIsolationProblem('stop', `${HOME}/Library/Application Support/Renaski`, tmp, { [TEST_ISOLATION_ENV]: '1' }, 'darwin', HOME) ?? '', /refuses a production data folder/);
  assert.match(launcherIsolationProblem('stop', '/Users/other/Library/Application Support/Renaski', tmp, { [TEST_ISOLATION_ENV]: '1' }, 'darwin', HOME) ?? '', /stops only a data folder inside the temporary folder/);
  // A scratch home inside the temporary folder is scratch: its own legacy and desktop folders may be stopped.
  assert.equal(launcherIsolationProblem('stop', `${HOME}/Library/Application Support/Renaski Desktop Dev`, HOME, { [TEST_ISOLATION_ENV]: '1' }, 'darwin', HOME), null);
  // Isolation off: production behaviour is exactly as before.
  for (const cmd of ['start', 'stop', 'db']) assert.equal(launcherIsolationProblem(cmd, `${HOME}/Library/Application Support/Renaski`, tmp, {}, 'darwin', HOME), null, cmd);
});

test('a declared test database that answers but cannot prove it is disposable stops the test process (ADR 1077)', async () => {
  // Something listens, as the owner's live server did on 2026-12-20: its name and port pass every rule,
  // but it carries no marker and will not say what it is, so no test may start against it.
  const net = await import('node:net');
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as import('node:net').AddressInfo).port;
  try {
    const url = `postgresql://t:t@127.0.0.1:${port}/renaski_test_x`;
    const run = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const cp = require('node:child_process') as typeof import('node:child_process');
      const p = cp.spawn(process.execPath, ['--import', 'tsx', '--import', './src/test-isolation-bootstrap.mjs', '-e', "process.stdout.write('started')"], {
        cwd: path.resolve(__dirname, '..'),
        env: { PATH: process.env.PATH, HOME: '/nonexistent-home', DATABASE_URL: url, RENASKI_TEST_DATABASE: `127.0.0.1:${port}/renaski_test_x` },
      });
      let stdout = '';
      let stderr = '';
      p.stdout.on('data', (d) => (stdout += d));
      p.stderr.on('data', (d) => (stderr += d));
      p.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    assert.notEqual(run.status, 0);
    assert.doesNotMatch(run.stdout, /started/);
    assert.match(run.stderr, /not a proven disposable one/);
    assert.doesNotMatch(run.stderr, /t:t@/, 'never the URL');
  } finally {
    server.close();
  }
});
