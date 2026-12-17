import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { APP_ROOT } from './app-root';
import { announcedVersion, releaseIsFor, releasesApiUrl, releasesPageUrl, updatesByInstaller } from './release-source';
import { parseVersion } from './versions';

// ADR 1064, B9: the update check asks this install's own repository, and nothing when none is named.

test('a GitHub repository field becomes its releases API address', () => {
  const api = 'https://api.github.com/repos/kereneyal/renaski/releases/latest';
  assert.equal(releasesApiUrl({ type: 'git', url: 'https://github.com/kereneyal/renaski.git' }), api);
  assert.equal(releasesApiUrl('https://github.com/kereneyal/renaski'), api);
  assert.equal(releasesApiUrl({ url: 'git+https://github.com/kereneyal/renaski.git' }), api);
});

test('anything else asks nothing', () => {
  for (const value of [undefined, null, 42, {}, { url: 7 }, 'https://gitlab.com/a/b', 'http://github.com/a/b', 'https://github.com/a', 'https://github.com/a/b/c', 'github:a/b']) {
    assert.equal(releasesApiUrl(value), null, String(JSON.stringify(value)));
  }
});

test('this checkout asks its own repository, and no source names the upstream releases address', () => {
  const pkg = JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as { repository?: unknown };
  assert.equal(releasesApiUrl(pkg.repository), 'https://api.github.com/repos/kereneyal/renaski/releases/latest');
  const src = path.join(APP_ROOT, 'src');
  const hits = readdirSync(src, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !e.name.includes('.test.'))
    .filter((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8').includes('applypack/applypack/releases'));
  assert.deepEqual(hits.map((e) => e.name), []);
});

test('releasesPageUrl: the GitHub Releases page of the repository package.json names, or nothing', () => {
  assert.equal(releasesPageUrl({ type: 'git', url: 'https://github.com/kereneyal/renaski.git' }), 'https://github.com/kereneyal/renaski/releases');
  assert.equal(releasesPageUrl('git+https://github.com/someone/thing'), 'https://github.com/someone/thing/releases');
  assert.equal(releasesPageUrl('https://gitlab.com/a/b'), null);
  assert.equal(releasesPageUrl(undefined), null);
});

test('a release is offered only where one of its installers runs; one with no installer is source, for everyone', () => {
  const windows = ['Renaski-Setup-2.64.0-x64.exe', 'SHA256SUMS'];
  const mac = ['Renaski-2.64.0-arm64.dmg', 'SHA256SUMS'];
  assert.equal(releaseIsFor('darwin', windows), false);
  assert.equal(releaseIsFor('win32', windows), true);
  assert.equal(releaseIsFor('win32', mac), false);
  assert.equal(releaseIsFor('darwin', mac), true);
  for (const p of ['darwin', 'win32', 'linux'] as const) {
    assert.equal(releaseIsFor(p, [...mac, ...windows]), true);
    assert.equal(releaseIsFor(p, []), true);
  }
});

test('the update check: an installed desktop app skips another system’s installers; a source install never skips', () => {
  const isVersion = (t: string): boolean => parseVersion(t) !== null;
  const macOnly = ['Renaski-2.64.0-arm64.dmg', 'Renaski-2.64.0-x64.dmg', 'SHA256SUMS'];
  const windowsOnly = ['Renaski-Setup-2.64.0-x64.exe', 'SHA256SUMS'];
  const mixed = [...macOnly, ...windowsOnly];
  const sourceOnly = ['renaski-2.64.0-lgpl-sources.tar.gz'];
  const cases: [NodeJS.Platform, boolean, readonly string[], string | null][] = [
    // macOS desktop
    ['darwin', true, macOnly, '2.64.0'], ['darwin', true, windowsOnly, null], ['darwin', true, mixed, '2.64.0'], ['darwin', true, sourceOnly, '2.64.0'],
    // macOS source
    ['darwin', false, macOnly, '2.64.0'], ['darwin', false, windowsOnly, '2.64.0'], ['darwin', false, mixed, '2.64.0'], ['darwin', false, sourceOnly, '2.64.0'],
    // Windows desktop
    ['win32', true, macOnly, null], ['win32', true, windowsOnly, '2.64.0'], ['win32', true, mixed, '2.64.0'], ['win32', true, sourceOnly, '2.64.0'],
    // Windows source
    ['win32', false, macOnly, '2.64.0'], ['win32', false, windowsOnly, '2.64.0'], ['win32', false, mixed, '2.64.0'], ['win32', false, sourceOnly, '2.64.0'],
    // Linux source
    ['linux', false, macOnly, '2.64.0'], ['linux', false, windowsOnly, '2.64.0'], ['linux', false, mixed, '2.64.0'], ['linux', false, sourceOnly, '2.64.0'],
  ];
  for (const [platform, desktop, assets, want] of cases) {
    assert.equal(announcedVersion({ tag: 'v2.64.0', assets }, platform, desktop, isVersion), want, `${platform} ${desktop ? 'desktop' : 'source'} ${assets.join(',')}`);
  }
  // A tag that is not a version announces nothing, anywhere.
  for (const desktop of [true, false]) assert.equal(announcedVersion({ tag: 'nightly', assets: mixed }, 'darwin', desktop, isVersion), null);
});

test('installer wording in Settings is the Windows desktop app’s alone; macOS and source installs keep theirs', () => {
  assert.equal(updatesByInstaller('win32', true), true);
  for (const [platform, desktop] of [['win32', false], ['darwin', true], ['darwin', false], ['linux', false]] as const) assert.equal(updatesByInstaller(platform, desktop), false, `${platform} ${desktop}`);
});

test('the update check decides through announcedVersion and the desktop switch, not through the assets alone', () => {
  const source = readFileSync(path.join(APP_ROOT, 'src', 'update-check.ts'), 'utf8');
  assert.match(source, /announcedVersion\([^;]*process\.platform, desktopMode\(process\.env\)/);
  assert.doesNotMatch(source, /releaseIsFor\(/);
  assert.match(readFileSync(path.join(APP_ROOT, 'src', 'web', 'routes', 'settings.tsx'), 'utf8'), /installed: updatesByInstaller\(process\.platform, desktopMode\(process\.env\)\)/);
});
