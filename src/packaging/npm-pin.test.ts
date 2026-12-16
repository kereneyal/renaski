import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { npmPinOf, npmPinProblem } from './npm-pin';

test('npm pin: only an exact npm@x.y.z (with or without Corepack hash) pins a version', () => {
  assert.equal(npmPinOf({ packageManager: 'npm@11.19.1' }), '11.19.1');
  assert.equal(npmPinOf({ packageManager: ' npm@11.19.1 ' }), '11.19.1');
  assert.equal(npmPinOf({ packageManager: 'npm@11.19.1+sha512.0123456789abcdef' }), '11.19.1');
  for (const field of ['npm@^11.19.1', 'npm@11', 'npm@11.19', 'npm@latest', 'pnpm@9.0.0', 'yarn@4.1.0', 'npm', '', 'npm@11.19.1-beta.1']) {
    assert.equal(npmPinOf({ packageManager: field }), null, field);
  }
  assert.equal(npmPinOf({}), null);
  assert.equal(npmPinOf({ packageManager: 11 }), null);
});

test('npm pin: the build refuses a missing pin and any other npm, and says which to use', () => {
  assert.equal(npmPinProblem('11.19.1', '11.19.1\n'), null);
  assert.match(npmPinProblem('11.19.1', '10.9.3\n') ?? '', /npm 10\.9\.3 is not the pinned npm 11\.19\.1: install npm@11\.19\.1/);
  assert.match(npmPinProblem('11.19.1', '11.19.2') ?? '', /not the pinned/);
  assert.match(npmPinProblem('11.19.1', '') ?? '', /npm \(unknown\)/);
  assert.match(npmPinProblem(null, '11.19.1') ?? '', /pins no exact npm version/);
});

test("npm pin: this repository's package.json pins one exact npm, so desktop:build never installs with whatever npm is around", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { packageManager?: unknown };
  const pinned = npmPinOf(pkg);
  assert.ok(pinned, 'package.json must carry packageManager "npm@<x.y.z>"');
  assert.match(pinned!, /^\d+\.\d+\.\d+$/);
});
