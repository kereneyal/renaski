import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { secretStore, useSecretStore } from '../secrets/store';
import { DesktopConfigError, legacyDataDir } from './desktop-mode';
import { loadEnvironment } from './environment';

// ADR 1064, P1-1: a home folder made up for the test stands in for the person's. Nothing real is read or written.

const sandbox = mkdtempSync(path.join(tmpdir(), 'renaski-p11-'));
const home = path.join(sandbox, 'home');
// Where npm start keeps its data on the system running the test, under the made-up home.
const legacy = legacyDataDir(process.platform, {}, home);
const homeIsEmpty = (): boolean => !existsSync(home) || readdirSync(home).length === 0;
after(() => rmSync(sandbox, { recursive: true, force: true }));

function dotenvFile(lines: string[]): string {
  const dir = mkdtempSync(path.join(sandbox, 'envdir-'));
  const file = path.join(dir, '.env');
  writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

const devEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'development', ...extra });

test('desktop mode never reads a .env, even one beside it holding credentials', () => {
  const file = dotenvFile(['P11_CANARY=from-dotenv', 'ANTHROPIC_API_KEY=synthetic-not-a-key', 'APPLYPACK_DATA_DIR=/tmp/elsewhere']);
  const env = devEnv();
  assert.equal(loadEnvironment({ dotenvPath: file, env, platform: 'darwin', home, underLauncher: false }), true);
  assert.equal(env.P11_CANARY, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.APPLYPACK_DATA_DIR, undefined);
});

test('npm start still reads its .env, exactly as before', () => {
  const env: NodeJS.ProcessEnv = {};
  assert.equal(loadEnvironment({ dotenvPath: dotenvFile(['P11_CANARY=from-dotenv']), env, platform: 'darwin', home, underLauncher: false }), false);
  assert.equal(env.P11_CANARY, 'from-dotenv');
});

test('a .env can neither turn desktop mode on nor point npm start at a desktop app’s namespace', () => {
  assert.throws(
    () => loadEnvironment({ dotenvPath: dotenvFile(['APPLYPACK_DESKTOP=1']), env: {}, platform: 'darwin', home, underLauncher: false }),
    (e: unknown) => e instanceof DesktopConfigError && /came from a \.env file/.test(e.message),
  );
  assert.throws(
    () => loadEnvironment({ dotenvPath: dotenvFile(['APPLYPACK_KEYCHAIN_SERVICE=Renaski-Desktop']), env: {}, platform: 'darwin', home, underLauncher: false }),
    DesktopConfigError,
  );
});

test('an unsafe desktop configuration is refused before the secret store is opened', () => {
  const saved = { ...process.env };
  useSecretStore(null);
  Object.assign(process.env, devEnv({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski', APPLYPACK_SECRET_STORE: 'keychain' }));
  try {
    assert.throws(() => secretStore(), DesktopConfigError);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    useSecretStore(null);
  }
});

// --- the launcher, as a process ---------------------------------------------

const LAUNCHER = path.join(__dirname, 'launcher.ts');
const TSX = require.resolve('tsx');

/** Runs the launcher with nothing but the environment given: no inherited credentials, a made-up home. */
function launcher(args: string[], env: NodeJS.ProcessEnv, homeDir = home): { code: number | null; out: string } {
  const run = spawnSync(process.execPath, ['--import', TSX, LAUNCHER, ...args], {
    cwd: sandbox,
    // The marker travels with the child: without it the launcher would run unguarded (src/test-isolation.ts).
    // TMPDIR: the scratch folders are under the test's temporary folder, and the child must agree on which that is.
    env: { PATH: process.env.PATH, HOME: homeDir, TMPDIR: tmpdir(), APPLYPACK_NO_OPEN: '1', RENASKI_TEST_ISOLATION: '1', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

test('the launcher refuses a desktop configuration aimed at the legacy install, and creates nothing', () => {
  const run = launcher(['start'], devEnv({ APPLYPACK_DATA_DIR: legacy }));
  assert.equal(run.code, 1);
  assert.match(run.out, /refused to start/);
  assert.match(run.out, /legacy install's data folder/);
  assert.equal(existsSync(legacy), false, 'the legacy folder was not created');
  assert.ok(homeIsEmpty(), 'nothing was written under the home folder');
});

test('the launcher refuses a desktop process that inherited a credential, naming it without its value', () => {
  const run = launcher(['start'], devEnv({ OPENAI_API_KEY: 'synthetic-openai-value' }));
  assert.equal(run.code, 1);
  assert.match(run.out, /OPENAI_API_KEY is set/);
  assert.ok(!run.out.includes('synthetic-openai-value'));
  assert.ok(homeIsEmpty());
});

test('a safe desktop configuration resolves to its own folder, and npm start to its own, without touching either', () => {
  const desktop = launcher(['stop'], devEnv());
  assert.equal(desktop.code, 0, desktop.out);
  assert.match(desktop.out, /Renaski is not running/);
  const legacyRun = launcher(['stop'], {});
  assert.equal(legacyRun.code, 0, legacyRun.out);
  assert.match(legacyRun.out, /Renaski is not running/);
  // `stop` only looks for a lock: neither folder was created.
  assert.ok(homeIsEmpty());
});

test('the launcher refuses a desktop folder that is a link into the legacy folder, and leaves the legacy folder as it was', { skip: process.platform === 'win32' && 'symbolic links need privileges on Windows' }, () => {
  const otherHome = path.join(sandbox, 'home-links');
  const legacyHere = legacyDataDir(process.platform, {}, otherHome);
  mkdirSync(legacyHere, { recursive: true });
  writeFileSync(path.join(legacyHere, 'synthetic-marker'), 'not real data');
  const alias = path.join(sandbox, 'alias', 'Renaski Desktop Dev');
  mkdirSync(path.dirname(alias));
  symlinkSync(legacyHere, alias);
  const run = launcher(['start'], devEnv({ APPLYPACK_DATA_DIR: alias }), otherHome);
  assert.equal(run.code, 1, run.out);
  assert.match(run.out, /the data folder is a link/);
  assert.match(run.out, /legacy install's data folder/);
  assert.deepEqual(readdirSync(legacyHere), ['synthetic-marker'], 'no lock, no database, nothing written');
});

test('under test isolation the launcher starts nothing: a plain start fails cleanly and the scratch home stays empty', () => {
  const run = launcher(['start'], {});
  assert.notEqual(run.code, 0, run.out);
  assert.match(run.out, /test isolation: the launcher does not run "start"/);
  assert.ok(homeIsEmpty(), 'no folder, lock, cluster, log or backup was made under the scratch home');
});
