import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { appPackageJson, buildChannel } from '../packaging/app-manifest';
import { keychainServiceFor } from '../local/desktop-mode';
import { launcherEnv, shellAppDataDir, shellChannel, shellDataDir, shellProfile, shellSecretStore } from './policy';

/*
 * DR-RC2: a release app honours no data-folder override, so the signed-app drill isolates it with a made-up HOME. The
 * shell now takes the application-data folder from that HOME (desktop/src/main.ts → shellAppDataDir). These tests run
 * the shell's own decisions, as desktop/src/main.ts makes them, for a person's real home and for the drill's.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const REAL_HOME = '/Users/someone';
/** What Electron answers on macOS: the account's real folder, whatever $HOME says. */
const ELECTRON_APP_DATA = `${REAL_HOME}/Library/Application Support`;
const RELEASE_PKG = appPackageJson({ name: 'renaski', version: '9.9.9', license: 'MIT', repository: 'x', dependencies: {} }, buildChannel(true));
const QA_PKG = appPackageJson({ name: 'renaski', version: '9.9.9', license: 'MIT', repository: 'x', dependencies: {} }, buildChannel(false));

/** desktop/src/main.ts, from the packaged package.json and the process's HOME to the launcher's data folder and Keychain service. */
function startWith(pkg: unknown, home: string | undefined, overrides: { profile?: string; dataDir?: string; secretStore?: string } = {}) {
  const channel = shellChannel(pkg, true);
  const profile = shellProfile(true, channel, overrides.profile);
  const dataDir = shellDataDir(shellAppDataDir('darwin', home, ELECTRON_APP_DATA), profile, channel, overrides.dataDir);
  const secretStore = shellSecretStore('darwin', channel, overrides.secretStore);
  const env = launcherEnv({ platform: 'darwin', parent: home ? { HOME: home } : {}, profile, dataDir, secretStore });
  return { channel, profile, dataDir, secretStore, env, keychainService: keychainServiceFor(env) };
}

test('profile home: on macOS the application-data folder follows HOME; elsewhere, or without an absolute HOME, Electron’s as before', () => {
  assert.equal(shellAppDataDir('darwin', '/private/tmp/drill/home', ELECTRON_APP_DATA), '/private/tmp/drill/home/Library/Application Support');
  assert.equal(shellAppDataDir('darwin', REAL_HOME, ELECTRON_APP_DATA), ELECTRON_APP_DATA);
  for (const home of [undefined, '', 'relative/home', './x']) assert.equal(shellAppDataDir('darwin', home, ELECTRON_APP_DATA), ELECTRON_APP_DATA, String(home));
  assert.equal(shellAppDataDir('linux', '/home/x', '/home/x/.config'), '/home/x/.config');
  const roaming = 'C:\\Users\\x\\AppData\\Roaming';
  assert.equal(shellAppDataDir('win32', 'C:\\Users\\x', roaming, 'D:\\Local'), 'D:\\Local', 'Windows: the local folder, never the roaming one');
  assert.equal(shellAppDataDir('win32', 'C:\\Users\\x', roaming), 'C:\\Users\\x\\AppData\\Local');
  assert.throws(() => shellAppDataDir('win32', undefined, roaming));
});

test('profile home: a person’s release app still uses ~/Library/Application Support/Renaski Desktop and the Renaski-Desktop Keychain service', () => {
  const run = startWith(RELEASE_PKG, REAL_HOME);
  assert.equal(run.channel, 'release');
  assert.equal(run.profile, 'production');
  assert.equal(run.dataDir, `${REAL_HOME}/Library/Application Support/Renaski Desktop`);
  assert.equal(run.secretStore, 'keychain');
  assert.equal(run.keychainService, 'Renaski-Desktop');
  assert.equal(run.env.HOME, REAL_HOME);
  assert.equal(run.env.APPLYPACK_DATA_DIR, run.dataDir);
});

test('profile home: a release app started with a made-up HOME keeps its whole profile inside it, never the real one', () => {
  const drillHome = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-profile-home-'));
  try {
    // Every QA-only variable set, as the drill sets them: the release ignores them all.
    const qaDir = path.join(drillHome, '..', 'Renaski Desktop');
    const run = startWith(RELEASE_PKG, drillHome, { profile: 'development', dataDir: qaDir, secretStore: 'file' });
    assert.equal(run.channel, 'release');
    assert.equal(run.dataDir, path.join(drillHome, 'Library', 'Application Support', 'Renaski Desktop'));
    assert.ok(run.dataDir.startsWith(`${drillHome}${path.sep}`));
    assert.notEqual(run.dataDir, qaDir);
    assert.ok(!run.dataDir.startsWith(`${ELECTRON_APP_DATA}${path.sep}`));
    assert.ok(!run.dataDir.startsWith(`${os.homedir()}${path.sep}Library`));
    // The launcher, and the `security` it runs for the Keychain, get the made-up HOME too: the login keychain of a home
    // with none. The service is still the production one, so nothing else changes.
    assert.equal(run.env.HOME, drillHome);
    assert.equal(run.secretStore, 'keychain');
    assert.equal(run.keychainService, 'Renaski-Desktop');
    assert.deepEqual(fs.readdirSync(drillHome), []);
  } finally {
    fs.rmSync(drillHome, { recursive: true, force: true });
  }
});

test('profile home: local and QA builds keep their behaviour, under the same HOME rule', () => {
  const qa = startWith(QA_PKG, REAL_HOME, { profile: 'development', dataDir: '/tmp/qa/Renaski Desktop Dev', secretStore: 'file' });
  assert.equal(qa.channel, 'local-qa');
  assert.equal(qa.profile, 'development');
  assert.equal(qa.dataDir, '/tmp/qa/Renaski Desktop Dev');
  assert.equal(qa.secretStore, 'file');
  assert.equal(qa.keychainService, 'Renaski-Desktop-Dev');
  const plain = startWith(QA_PKG, REAL_HOME);
  assert.equal(plain.dataDir, `${REAL_HOME}/Library/Application Support/Renaski Desktop`);
  assert.equal(plain.keychainService, 'Renaski-Desktop');
  // The channel written for a release candidate is still exactly `release`.
  assert.deepEqual(RELEASE_PKG.renaskiDesktop, { channel: 'release' });
});

test('profile home: the shell takes the folder from os.homedir() through shellAppDataDir, and the drill isolates a release app by HOME', () => {
  const main = fs.readFileSync(path.join(ROOT, 'desktop', 'src', 'main.ts'), 'utf8');
  assert.match(main, /shellDataDir\(shellAppDataDir\(process\.platform, os\.homedir\(\), app\.getPath\('appData'\), process\.env\.LOCALAPPDATA\), PROFILE, CHANNEL, process\.env\.RENASKI_DESKTOP_DATA_DIR\)/);
  assert.doesNotMatch(main, /shellDataDir\(app\.getPath\('appData'\)/);
  const drill = fs.readFileSync(path.join(ROOT, 'desktop', 'scripts', 'shell-drill.mjs'), 'utf8');
  assert.match(drill, /const dataDir = RELEASE \? path\.join\(home, 'Library', 'Application Support', PROFILE_NAME\) : qaDataDir;/);
  assert.match(drill, /HOME: home,/);
  assert.match(drill, /a release ignores the QA data-folder override/);
  assert.match(drill, /under the drill’s home the release app reaches no real keychain/);
  // The drill is not weakened for a release: the link checks still run, caught in the main process instead of opened.
  assert.match(drill, /shell\.openExternal = async \(link\) => void caught\.push\(link\);/);
  assert.match(drill, /check\('a file: link goes nowhere'/);
});
