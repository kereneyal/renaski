import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { APP_ROOT } from './app-root';
import { releasesApiUrl, releasesPageUrl } from './release-source';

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
