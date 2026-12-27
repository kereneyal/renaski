import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initdbArgs } from '../local/postgres-setup';
import { disposableInitdbArgs } from './disposable-db';

const PLATFORMS: NodeJS.Platform[] = ['darwin', 'linux', 'win32'];

test('a throwaway cluster is made with the locale each system has (Windows has no C.UTF-8)', () => {
  assert.ok(disposableInitdbArgs('/d', 'u', 'win32').includes('--locale-provider=icu'));
  assert.ok(!disposableInitdbArgs('/d', 'u', 'win32').includes('--locale=C.UTF-8'));
  assert.ok(disposableInitdbArgs('/d', 'u', 'darwin').includes('--locale=C.UTF-8'));
  assert.ok(disposableInitdbArgs('/d', 'u', 'linux').includes('--locale=C.UTF-8'));
});

test("a throwaway cluster keeps the install's encoding and locale, and only trades the password for trust", () => {
  for (const platform of PLATFORMS) {
    const install = initdbArgs('/d', 'u', '/pw', platform);
    const disposable = disposableInitdbArgs('/d', 'u', platform);
    assert.deepEqual(
      disposable.filter((arg) => arg !== '--auth=trust'),
      install.filter((arg) => !arg.startsWith('--auth=') && !arg.startsWith('--pwfile=')),
      platform,
    );
    assert.equal(disposable.filter((arg) => arg.startsWith('--auth=')).join(), '--auth=trust', platform);
    assert.ok(disposable.includes('--encoding=UTF8'), platform);
    assert.ok(!disposable.some((arg) => arg.startsWith('--pwfile=')), platform);
  }
});
