import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { affectedTests, changeRange } from './test-select';

const sources = new Map([
  ['src/a.ts', 'export const a = 1;'],
  ['src/b.ts', "import { a } from './a';"],
  ['src/b.test.ts', "import { b } from './b';"],
  ['src/c.test.ts', "import { c } from './c'; read('src/d.ts')"],
  ['src/c.ts', 'export const c = 1;'],
  ['src/d.ts', 'export const d = 1;'],
  ['src/page.test.tsx', "import { p } from './page';"],
  ['src/page.tsx', 'export const p = 1;'],
  ['desktop/src/main.ts', "import { a } from '../../src/a';"],
]);
const ALL = ['src/b.test.ts', 'src/c.test.ts', 'src/page.test.tsx'];

test('TypeScript under src/ and desktop/src/ narrows the choice through its importers and the tests that name it', () => {
  assert.deepEqual(affectedTests(sources, ['src/a.ts']), { tests: ['src/b.test.ts'], all: false, unmapped: [] });
  assert.deepEqual(affectedTests(sources, ['src/c.test.ts']).tests, ['src/c.test.ts']);
  assert.deepEqual(affectedTests(sources, ['src/d.ts']).tests, ['src/c.test.ts'], 'read as text');
  assert.deepEqual(affectedTests(sources, ['src/page.tsx']).tests, ['src/page.test.tsx']);
  assert.deepEqual(affectedTests(sources, ['desktop/src/main.ts']), { tests: [], all: false, unmapped: [] });
});

test('anything else runs the whole suite: no import shows what reads it', () => {
  for (const file of [
    'package.json', 'package-lock.json', 'desktop/package.json', 'desktop/package-lock.json', 'tsconfig.json', 'prisma/schema.prisma',
    'scripts/release.sh', 'desktop/scripts/smoke-win.mjs', 'desktop/nsis/installer.nsh', 'desktop/electron-builder.win.config.cjs', 'desktop/win-build-guard.cjs',
    'src/i18n/catalog/en.json', 'src/countries.json', 'src/fixtures/job.html', 'src/resume/fonts/LiberationSans-Regular.ttf',
    '.github/workflows/windows.yml', 'third-party/windows/record.json', 'third-party/lgpl-sources.json', 'docs/windows.md', 'README.md',
    'src/generated/prisma/client.ts', 'src/web/public/app.js',
  ]) {
    const selection = affectedTests(sources, ['src/a.ts', file]);
    assert.equal(selection.all, true, file);
    assert.deepEqual(selection.tests, ALL, file);
    assert.deepEqual(selection.unmapped, [file], file);
  }
});

test('a TypeScript file that is gone cannot be followed, so everything runs', () => {
  const selection = affectedTests(sources, ['src/removed.ts']);
  assert.equal(selection.all, true);
  assert.deepEqual(selection.unmapped, ['src/removed.ts']);
});

test('the range: uncommitted work; else the last commit; else a clear refusal; --base when given', () => {
  assert.deepEqual(changeRange([], { uncommitted: true, headHasParent: true }), { ok: true, base: 'HEAD', label: 'what is not committed' });
  const last = changeRange([], { uncommitted: false, headHasParent: true });
  assert.ok(last.ok && last.base === 'HEAD~1', 'after a commit, the commit is checked');
  const none = changeRange([], { uncommitted: false, headHasParent: false });
  assert.ok(!none.ok && /--base/.test(none.reason));
  assert.deepEqual(changeRange(['--base', 'main'], { uncommitted: false, headHasParent: false }), { ok: true, base: 'main', label: 'changes since the merge base with main' });
  for (const argv of [['--base'], ['--base', '--list']]) {
    const r = changeRange(argv, { uncommitted: true, headHasParent: true });
    assert.ok(!r.ok, argv.join(' '));
  }
});

test('the runner always type-checks both projects and never reports success without a check', () => {
  const script = fs.readFileSync(path.join(__dirname, 'scripts', 'test-changed.ts'), 'utf8');
  const run = script.slice(script.indexOf('// Both type checks'));
  assert.match(run, /node\(APP_ROOT, tsc, '--noEmit'\) !== 0\) return 1;\s+if \(node\(path\.join\(APP_ROOT, 'desktop'\), tsc, '-p', '\.', '--noEmit'\) !== 0\) return 1;/);
  // No early success: the only `return 0` before the type checks is the explicit --list.
  const before = script.slice(script.indexOf('function main()'), script.indexOf('// Both type checks'));
  assert.equal((before.match(/return 0;/g) ?? []).length, 1);
  assert.match(before, /if \(process\.argv\.includes\('--list'\)\) \{[^}]*return 0;/);
  assert.doesNotMatch(script, /changed\.length === 0\) return 0/);
});
