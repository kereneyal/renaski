import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { dataDirFor } from './data-dir';
import {
  DESKTOP_FORBIDDEN_ENV,
  DesktopConfigError,
  desktopMode,
  isolationProblems,
  keychainServiceFor,
  legacyDataDir,
  resolveDesktopConfig,
  type IsolationContext,
} from './desktop-mode';

// ADR 1064, P1-1. Every path below is under a made-up home; nothing here reads the disk.

const HOME = '/Users/synthetic-tester';
const MAC: IsolationContext = { platform: 'darwin', home: HOME, underLauncher: false };
const SUPPORT = `${HOME}/Library/Application Support`;
const prod = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'production', ...extra });
const dev = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'development', ...extra });

test('desktop mode is 1 or nothing; any other value is refused', () => {
  assert.equal(desktopMode({}), false);
  assert.equal(desktopMode({ APPLYPACK_DESKTOP: '' }), false);
  assert.equal(desktopMode({ APPLYPACK_DESKTOP: '1' }), true);
  for (const value of ['0', 'true', 'yes', '2']) assert.throws(() => desktopMode({ APPLYPACK_DESKTOP: value }), DesktopConfigError, value);
});

test('npm start as configured today has nothing to answer for, and keeps its folder and Keychain service', () => {
  for (const env of [{}, { APPLYPACK_DATA_DIR: '/mnt/big/applypack' }, { DATABASE_URL: 'postgresql://a:b@localhost:5433/x', ANTHROPIC_API_KEY: 'synthetic' }]) {
    assert.deepEqual(isolationProblems(env, MAC), []);
  }
  assert.equal(dataDirFor('darwin', {}, HOME), `${SUPPORT}/Renaski`);
  assert.equal(keychainServiceFor({}), 'Renaski');
  // A QA run of npm start may name its own service, as long as it is no desktop app's.
  assert.equal(keychainServiceFor({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-QA' }), 'Renaski-QA');
  assert.deepEqual(isolationProblems({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-QA' }, MAC), []);
});

test('each desktop profile has its own folder and Keychain service, never the legacy ones', () => {
  const p = resolveDesktopConfig(prod(), MAC);
  assert.deepEqual(p, { profile: 'production', dataDir: `${SUPPORT}/Renaski Desktop`, keychainService: 'Renaski-Desktop' });
  const d = resolveDesktopConfig(dev(), MAC);
  assert.deepEqual(d, { profile: 'development', dataDir: `${SUPPORT}/Renaski Desktop Dev`, keychainService: 'Renaski-Desktop-Dev' });
  // Every reader of the data folder and the service gets the same answer, with nothing moved by hand.
  assert.equal(dataDirFor('darwin', prod(), HOME), `${SUPPORT}/Renaski Desktop`);
  assert.equal(dataDirFor('darwin', dev(), HOME), `${SUPPORT}/Renaski Desktop Dev`);
  assert.equal(keychainServiceFor(prod()), 'Renaski-Desktop');
  assert.equal(keychainServiceFor(dev()), 'Renaski-Desktop-Dev');
  for (const c of [p, d]) {
    assert.notEqual(c.dataDir, legacyDataDir('darwin', {}, HOME));
    assert.notEqual(c.keychainService, 'Renaski');
  }
  // Windows keeps the same names under LOCALAPPDATA; the legacy install stays in the roaming folder.
  const win = resolveDesktopConfig(dev({ APPDATA: 'C:\\Users\\Synth\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Synth\\AppData\\Local', APPLYPACK_SECRET_STORE: 'sealed' }), { platform: 'win32', home: 'C:\\Users\\Synth', underLauncher: false });
  assert.equal(win.dataDir, 'C:\\Users\\Synth\\AppData\\Local\\Renaski Desktop Dev');
  assert.equal(legacyDataDir('win32', { APPDATA: 'C:\\Users\\Synth\\AppData\\Roaming' }, 'C:\\Users\\Synth'), 'C:\\Users\\Synth\\AppData\\Roaming\\Renaski');
});

test('a temporary folder is accepted when it carries the profile’s name', () => {
  const ok = resolveDesktopConfig(dev({ APPLYPACK_DATA_DIR: '/tmp/qa-123/Renaski Desktop Dev', APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-Desktop-Dev' }), MAC);
  assert.equal(ok.dataDir, '/tmp/qa-123/Renaski Desktop Dev');
});

/** The one problem an environment is refused for, matched by its words. */
function refused(env: NodeJS.ProcessEnv, words: RegExp, ctx: IsolationContext = MAC): void {
  const problems = isolationProblems(env, ctx);
  assert.ok(problems.some((p) => words.test(p)), `expected ${words} in ${JSON.stringify(problems)}`);
  assert.throws(() => resolveDesktopConfig(env, ctx), DesktopConfigError);
}

test('refused: no profile, or one that is not a profile', () => {
  refused({ APPLYPACK_DESKTOP: '1' }, /APPLYPACK_DESKTOP_PROFILE must be production or development/);
  refused({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'staging' }, /APPLYPACK_DESKTOP_PROFILE must be/);
  assert.throws(() => keychainServiceFor({ APPLYPACK_DESKTOP: '1' }), DesktopConfigError, 'no fallback to the legacy service');
  assert.throws(() => dataDirFor('darwin', { APPLYPACK_DESKTOP: '1' }, HOME), DesktopConfigError, 'no fallback to the legacy folder');
});

test('refused: the legacy install’s data folder, a folder inside it, or one that holds it', () => {
  refused(prod({ APPLYPACK_DATA_DIR: `${SUPPORT}/Renaski` }), /legacy install's data folder/);
  refused(prod({ APPLYPACK_DATA_DIR: `${SUPPORT}/renaski` }), /legacy install's data folder/);
  refused(prod({ APPLYPACK_DATA_DIR: `${SUPPORT}/Renaski/Renaski Desktop` }), /legacy install's data folder/);
  refused(prod({ APPLYPACK_DATA_DIR: SUPPORT }), /legacy install's data folder/);
});

test('refused: the legacy Keychain service, the other profile’s, or a malformed one', () => {
  refused(prod({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski' }), /legacy install's Keychain service/);
  refused(dev({ APPLYPACK_KEYCHAIN_SERVICE: 'renaski' }), /legacy install's Keychain service/);
  refused(dev({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-Desktop' }), /production desktop app's Keychain service/);
  refused(prod({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-Desktop-Dev' }), /development desktop app's Keychain service/);
  refused(prod({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski Desktop' }), /letters, digits/);
});

test('refused: development pointed at production’s folder, or the other way round, or an unnamed folder', () => {
  refused(dev({ APPLYPACK_DATA_DIR: `${SUPPORT}/Renaski Desktop` }), /production desktop app's data folder/);
  refused(prod({ APPLYPACK_DATA_DIR: `${SUPPORT}/Renaski Desktop Dev` }), /development desktop app's data folder/);
  refused(dev({ APPLYPACK_DATA_DIR: '/tmp/qa-123/somewhere' }), /must be named "Renaski Desktop Dev"/);
  refused(dev({ APPLYPACK_DATA_DIR: 'relative/Renaski Desktop Dev' }), /absolute path/);
});

test('refused: any credential, outside database or chosen AI engine inherited from the environment', () => {
  for (const name of DESKTOP_FORBIDDEN_ENV) refused(dev({ [name]: 'synthetic-value' }), new RegExp(`^${name} is set`));
  // The worker and the dashboard are handed the launcher's own database, on this machine, and nothing else.
  const child: IsolationContext = { ...MAC, underLauncher: true };
  assert.deepEqual(isolationProblems(dev({ DATABASE_URL: 'postgresql://applypack:x@127.0.0.1:5434/postgres' }), child), []);
  refused(dev({ DATABASE_URL: 'postgresql://applypack:x@db.example.invalid:5432/postgres' }), /not the database the launcher started/, child);
  // The launcher itself takes no DATABASE_URL at all.
  refused(dev({ DATABASE_URL: 'postgresql://applypack:x@127.0.0.1:5434/postgres' }), /DATABASE_URL is set/);
});

test('refused: secrets held in memory, which the next start would lose', () => {
  refused(dev({ APPLYPACK_SECRET_STORE: 'memory' }), /would lose every key/);
  refused(dev({ APPLYPACK_SECRET_STORE: 'vault' }), /must be keychain, file or sealed/);
  assert.deepEqual(isolationProblems(dev({ APPLYPACK_SECRET_STORE: 'file' }), MAC), []);
});

test('refused, outside desktop mode: npm start pointed at a desktop app’s folder or Keychain service', () => {
  refused({ APPLYPACK_DATA_DIR: `${SUPPORT}/Renaski Desktop` }, /a desktop app's data folder/);
  refused({ APPLYPACK_DATA_DIR: '/tmp/x/Renaski Desktop Dev' }, /a desktop app's data folder/);
  refused({ APPLYPACK_KEYCHAIN_SERVICE: 'Renaski-Desktop' }, /a desktop app's Keychain service/);
  refused({ APPLYPACK_DESKTOP_PROFILE: 'production' }, /APPLYPACK_DESKTOP is not/);
});

test('a refusal names every problem and quotes no value', () => {
  const secret = 'synthetic-credential-zq9';
  const err = (() => {
    try {
      resolveDesktopConfig(prod({ ANTHROPIC_API_KEY: secret, APPLYPACK_KEYCHAIN_SERVICE: 'Renaski', APPLYPACK_DATA_DIR: `${SUPPORT}/Renaski` }), MAC);
    } catch (e) {
      return e as DesktopConfigError;
    }
    throw new Error('not refused');
  })();
  assert.ok(err.problems.length >= 3);
  assert.ok(!err.message.includes(secret));
});

test('refused: a desktop dashboard on any address but 127.0.0.1, or on a fixed port (ADR 1064, P1-2)', () => {
  refused(dev({ WEB_HOST: '0.0.0.0' }), /WEB_HOST may only be 127\.0\.0\.1/);
  refused(dev({ WEB_HOST: 'localhost' }), /WEB_HOST may only be 127\.0\.0\.1/);
  refused(dev({ WEB_PORT: '4747' }), /WEB_PORT may only be 0/);
  assert.deepEqual(isolationProblems(dev({ WEB_HOST: '127.0.0.1', WEB_PORT: '0' }), MAC), []);
  // npm start keeps choosing its own host and port.
  assert.deepEqual(isolationProblems({ WEB_HOST: '0.0.0.0', WEB_PORT: '4800' }, MAC), []);
});

test('a Windows desktop process refuses every secret store but the sealed one, on Electron or plain Node; npm start keeps its file', () => {
  // The isolation check no longer asks which runtime this is: a desktop process on plain Node is held to the same rule.
  const ctx = { platform: 'win32' as const, home: 'C:\\Users\\Synth', underLauncher: false };
  for (const env of [prod, dev]) {
    for (const store of [undefined, 'file', 'keychain', 'memory', 'FILE']) {
      const problems = isolationProblems(env(store ? { APPLYPACK_SECRET_STORE: store } : {}), ctx);
      assert.ok(problems.some((p) => /SECRET_STORE/.test(p)), String(store));
    }
    assert.deepEqual(isolationProblems(env({ APPLYPACK_SECRET_STORE: 'sealed' }), ctx), []);
    assert.deepEqual(isolationProblems(env({ APPLYPACK_SECRET_STORE: 'sealed' }), { ...ctx, underLauncher: true }), []);
  }
  // npm start on Windows is not desktop mode: its file store, in its own folder, is as it was.
  assert.deepEqual(isolationProblems({ APPLYPACK_SECRET_STORE: 'file' }, ctx), []);
  assert.deepEqual(isolationProblems({}, ctx), []);
  assert.deepEqual(isolationProblems(prod({ APPLYPACK_SECRET_STORE: 'keychain' }), MAC), [], 'macOS is as it was');
  assert.deepEqual(isolationProblems(prod({}), MAC), [], 'macOS is as it was');
});

test('a plain Node desktop process on Windows that asks for the file store stops before any secret is touched', () => {
  // The check as a desktop process on plain Node runs it, before anything else; the home comes over the environment.
  const script = "require('./src/local/desktop-mode').assertIsolation(process.env, { platform: 'win32', home: process.env.SYNTH_HOME, underLauncher: false }); process.stdout.write('reached');";
  const plain = spawnSync(process.execPath, ['--import', 'tsx', '-e', script], {
    cwd: path.resolve(__dirname, '..', '..'),
    env: { PATH: process.env.PATH ?? '', SYNTH_HOME: 'C:\\Users\\Synth', APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'production', APPLYPACK_SECRET_STORE: 'file' },
    encoding: 'utf8',
  });
  assert.equal(typeof process.versions.electron, 'undefined', 'this test runs on plain Node');
  assert.notEqual(plain.status, 0);
  assert.doesNotMatch(plain.stdout, /reached/);
  assert.match(plain.stderr, /must be sealed in Renaski for Windows/);
});
