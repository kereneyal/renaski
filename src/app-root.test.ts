import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { APP_ROOT, PUBLIC_DIR, appRootFrom, publicFile } from './app-root';
import { loadKeywordMatcher } from './resume/keyword-matcher';
import { loadLineDiff } from './resume/line-diff';

// ADR 1064, B2: Renaski's own files are found from the code's location, never from the working directory.

test('the root is the folder above src/ or dist/', () => {
  assert.equal(appRootFrom(path.join('/opt', 'renaski', 'src')), path.resolve('/opt/renaski'));
  assert.equal(appRootFrom(path.join('/opt', 'renaski', 'dist')), path.resolve('/opt/renaski'));
  assert.ok(existsSync(path.join(APP_ROOT, 'package.json')));
  assert.ok(path.isAbsolute(PUBLIC_DIR));
  assert.ok(existsSync(publicFile('target.mjs')));
});

// Both load their browser module lazily, on the first call: after the working directory has moved.
test('the browser modules the server imports still load when the process runs in another folder', async () => {
  const away = mkdtempSync(path.join(tmpdir(), 'renaski-cwd-'));
  const before = process.cwd();
  process.chdir(away);
  try {
    const matcher = await loadKeywordMatcher();
    assert.equal(typeof matcher.orderKeywords, 'function');
    assert.ok(Array.isArray((await loadLineDiff()).diffLines('a\nb', 'a\nc')));
  } finally {
    process.chdir(before);
    rmSync(away, { recursive: true, force: true });
  }
});

test('no runtime module reads an asset relative to the working directory', () => {
  const src = path.join(APP_ROOT, 'src');
  const offenders: string[] = [];
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || entry.name.includes('.test.')) continue;
    const file = path.join(entry.parentPath, entry.name);
    const rel = path.relative(src, file).replace(/\\/g, '/');
    // Developer tools that run from a checkout on purpose.
    if (/^(scripts|tutorial-studio|packaging)\//.test(rel) || rel === 'privacy/terms-source.ts') continue;
    const code = readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
    if (/path\.resolve\(\s*['"]src\/|['"]\.\/src\/|process\.cwd\(\)/.test(code)) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});
