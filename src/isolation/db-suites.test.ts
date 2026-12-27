import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverDatabaseSuites, runDatabaseSuites } from './db-suites';

test('database suite discovery finds every nested DB-only test in stable order', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'renaski-db-suites-'));
  try {
    mkdirSync(path.join(dir, 'web'));
    for (const file of ['z.db.test.ts', 'a.test.ts', 'web/b.db.test.ts', 'web/a.db.test.ts']) writeFileSync(path.join(dir, file), '');
    assert.deepEqual(discoverDatabaseSuites(dir), ['web/a.db.test.ts', 'web/b.db.test.ts', 'z.db.test.ts'].map((f) => path.join(dir, f)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each suite gets a separate serial run and failures survive later success', async () => {
  const events: string[] = [];
  const result = await runDatabaseSuites(['interviews', 'welcome', 'other'], async (suite) => {
    events.push(`start:${suite}`);
    await Promise.resolve();
    events.push(`end:${suite}`);
    return suite === 'interviews' ? 1 : 0;
  });
  assert.equal(result, 1);
  assert.deepEqual(events, ['start:interviews', 'end:interviews', 'start:welcome', 'end:welcome', 'start:other', 'end:other']);
  assert.equal(await runDatabaseSuites(['a', 'b'], async () => 0), 0);
  await assert.rejects(runDatabaseSuites([], async () => 0), /No database test suites found/);
});
