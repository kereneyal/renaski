import assert from 'node:assert/strict';
import { test } from 'node:test';
import { affectedTests } from './test-select';

const sources = new Map([
  ['src/a.ts', "export const a = 1;"],
  ['src/b.ts', "import { a } from './a';"],
  ['src/b.test.ts', "import { b } from './b';"],
  ['src/c.test.ts', "import { c } from './c'; read('desktop/installer.nsh')"],
  ['src/c.ts', "export const c = 1;"],
]);

test('a test runs when it changed, reaches the change, or names the file; a lockfile change runs all', () => {
  assert.deepEqual(affectedTests(sources, ['src/a.ts']).tests, ['src/b.test.ts']);
  assert.deepEqual(affectedTests(sources, ['src/c.test.ts']).tests, ['src/c.test.ts']);
  assert.deepEqual(affectedTests(sources, ['desktop/installer.nsh']).tests, ['src/c.test.ts']);
  assert.deepEqual(affectedTests(sources, ['docs/x.md']), { tests: [], all: false });
  assert.equal(affectedTests(sources, ['package-lock.json']).all, true);
});
