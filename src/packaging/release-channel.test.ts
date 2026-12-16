import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { APP_PACKAGE_IN_APP, appPackageJson, buildChannel, releaseChannelProblem } from './app-manifest';
import { identityProblems, type Identity } from './identity';
import { launcherEnv, shellChannel, shellDataDir, shellProfile, shellSecretStore } from '../desktop-shell/policy';
import { desktopDefaultDataDir, keychainServiceFor } from '../local/desktop-mode';

/*
 * DR-RC1 acceptance found the notarized release candidate built for the `local-qa` channel: desktop-build wrote that
 * value whatever it was asked, and no release path asked otherwise. A release candidate is now built for `release`,
 * says so in its own package.json, and is refused when it does not. What the shell does with each channel is pinned here
 * as the packaged app would run it, with the same functions desktop/src/main.ts calls.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const SOURCE = { name: 'renaski', version: '9.9.9', license: 'MIT', repository: { type: 'git', url: 'https://example.invalid/renaski.git' }, dependencies: {} };
const APP_DATA = '/Users/someone/Library/Application Support';
const HOME = '/Users/someone';
/** Every QA-only variable a person's environment could hold when they open the app. */
const QA_OVERRIDES = { profile: 'development', dataDir: '/tmp/qa/Renaski Desktop Dev', secretStore: 'file' } as const;

/** What the shell decides at start (desktop/src/main.ts), from the packaged package.json, and what the launcher then uses. */
function shellRun(appPackage: unknown, overrides: Partial<typeof QA_OVERRIDES> = {}) {
  const channel = shellChannel(appPackage, true);
  const profile = shellProfile(true, channel, overrides.profile);
  const dataDir = shellDataDir(APP_DATA, profile, channel, overrides.dataDir);
  const secretStore = shellSecretStore('darwin', channel, overrides.secretStore);
  const env = launcherEnv({ platform: 'darwin', parent: { HOME }, profile, dataDir, secretStore });
  return { channel, profile, dataDir, secretStore, devTools: channel === 'local-qa', keychainService: keychainServiceFor(env), launcherDataDir: desktopDefaultDataDir('darwin', { ...env, APPLYPACK_DATA_DIR: '' }, HOME) };
}

test('release channel: a release candidate is built for "release", and the shell runs it as a release', () => {
  assert.equal(buildChannel(true), 'release');
  const pkg = appPackageJson(SOURCE, buildChannel(true));
  assert.deepEqual(pkg.renaskiDesktop, { channel: 'release' });
  assert.equal(releaseChannelProblem(pkg), null);
  const run = shellRun(pkg, QA_OVERRIDES);
  // Every QA-only override is ignored, and there are no developer tools.
  assert.equal(run.channel, 'release');
  assert.equal(run.profile, 'production');
  assert.equal(run.dataDir, path.join(APP_DATA, 'Renaski Desktop'));
  assert.equal(run.secretStore, 'keychain');
  assert.equal(run.devTools, false);
});

test('release channel: a local build keeps local-qa and every QA-only behaviour it had', () => {
  assert.equal(buildChannel(false), 'local-qa');
  const pkg = appPackageJson(SOURCE, buildChannel(false));
  assert.deepEqual(pkg.renaskiDesktop, { channel: 'local-qa' });
  const plain = shellRun(pkg);
  assert.equal(plain.channel, 'local-qa');
  assert.equal(plain.profile, 'production');
  assert.equal(plain.dataDir, path.join(APP_DATA, 'Renaski Desktop'));
  assert.equal(plain.devTools, true);
  const qa = shellRun(pkg, QA_OVERRIDES);
  assert.equal(qa.profile, 'development');
  assert.equal(qa.dataDir, QA_OVERRIDES.dataDir);
  assert.equal(qa.secretStore, 'file');
  // A run from the repository (not packaged) is a QA run, as before.
  assert.equal(shellChannel(appPackageJson(SOURCE, 'release'), false), 'local-qa');
});

test('release channel: the production identity, data folder and Keychain service are those approved, in both channels', () => {
  const identity = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'identity.json'), 'utf8')) as Identity;
  assert.equal(identity.appId, 'io.github.kereneyal.renaski');
  assert.equal(identity.status, 'final');
  assert.deepEqual(identityProblems(identity, { release: true }), []);
  assert.deepEqual(identity.preserved.dataFolders, ['Renaski Desktop', 'Renaski Desktop Dev']);
  assert.deepEqual(identity.preserved.keychainServices, ['Renaski-Desktop', 'Renaski-Desktop-Dev']);
  for (const channel of ['release', 'local-qa'] as const) {
    const run = shellRun(appPackageJson(SOURCE, channel));
    assert.equal(run.dataDir, path.join(APP_DATA, 'Renaski Desktop'), channel);
    assert.equal(run.launcherDataDir, path.join(APP_DATA, 'Renaski Desktop'), channel);
    assert.equal(run.keychainService, 'Renaski-Desktop', channel);
  }
  // A release never reaches the legacy install's folder or service, whatever is asked.
  const release = shellRun(appPackageJson(SOURCE, 'release'), QA_OVERRIDES);
  assert.equal(release.keychainService, 'Renaski-Desktop');
  assert.notEqual(release.dataDir, path.join(APP_DATA, 'Renaski'));
});

test('release channel: fails closed — only an explicit "release" passes, though the shell would read a missing one as release', () => {
  for (const bad of [
    appPackageJson(SOURCE, 'local-qa'),
    { ...SOURCE },
    { ...SOURCE, renaskiDesktop: {} },
    { ...SOURCE, renaskiDesktop: null },
    { ...SOURCE, renaskiDesktop: { channel: 'Release' } },
    { ...SOURCE, renaskiDesktop: { channel: 'production' } },
    { ...SOURCE, renaskiDesktop: { channel: ['release'] } },
    null,
    'release',
  ]) assert.notEqual(releaseChannelProblem(bad), null, JSON.stringify(bad));
  // The shell's own default (a missing channel is a release) is exactly what the check does not rely on.
  assert.equal(shellChannel({ ...SOURCE }, true), 'release');
  assert.notEqual(releaseChannelProblem({ ...SOURCE }), null);
  assert.equal(APP_PACKAGE_IN_APP, 'Contents/Resources/app/package.json');
});

test('release channel: every desktop:release path that makes a distributable app builds a release candidate, and checks it', () => {
  const release = fs.readFileSync(path.join(ROOT, 'src', 'scripts', 'desktop-release.ts'), 'utf8');
  const fnBody = (name: string): string => {
    const start = release.indexOf(`function ${name}(`);
    assert.ok(start >= 0, name);
    const next = release.indexOf('\nfunction ', start + 1);
    return release.slice(start, next < 0 ? undefined : next);
  };
  const builds = (body: string): string[] => body.match(/tsx\('desktop-build\.ts', \[[^\]]*'--unsigned-app'[^\]]*\]\)/g) ?? [];
  for (const name of ['mainPrepare', 'mainRcSigning']) {
    const calls = builds(fnBody(name));
    assert.equal(calls.length, 1, name);
    assert.match(calls[0]!, /'--release-candidate'/, name);
    assert.match(fnBody(name), /validatePayload: \(\) => payloadProblems\(/, name);
  }
  // Step 3 of those runs refuses an app that is not a release-channel app.
  assert.match(fnBody('payloadProblems'), /releaseChannelProblem\(/);
  // The build writes the channel it is asked for, never a fixed one, and refuses a release candidate packed otherwise.
  const build = fs.readFileSync(path.join(ROOT, 'src', 'scripts', 'desktop-build.ts'), 'utf8');
  assert.doesNotMatch(build, /appPackageJson\(rootPackage, 'local-qa'\)/);
  assert.doesNotMatch(build, /channel: 'local-qa'/);
  assert.equal((build.match(/stageApp\(source, install, work, buildChannel\(releaseCandidate\)\)/g) ?? []).length, 2);
  assert.equal((build.match(/requireReleaseChannel\(app, releaseCandidate\)/g) ?? []).length, 2);
});

test('release channel: the frozen DR-RC1 kind of app (local-qa) is refused by the release payload check', () => {
  // A packaged app's folder as the release run reads it, with the package.json DR-RC1 shipped.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-channel-'));
  try {
    const file = path.join(dir, 'Renaski.app', APP_PACKAGE_IN_APP);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(appPackageJson(SOURCE, 'local-qa')));
    assert.match(releaseChannelProblem(JSON.parse(fs.readFileSync(file, 'utf8')))!, /"local-qa" channel, not "release"/);
    fs.writeFileSync(file, JSON.stringify(appPackageJson(SOURCE, 'release')));
    assert.equal(releaseChannelProblem(JSON.parse(fs.readFileSync(file, 'utf8'))), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
