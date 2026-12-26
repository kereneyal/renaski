import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localEmployerAliases, readEmployerAliases } from './employer-aliases';

test('local alias files are optional, validated, normalized, and isolated from tests', () => {
  const folder = mkdtempSync(join(tmpdir(), 'renaski-alias-test-'));
  const file = join(folder, 'employer-aliases.json');
  try {
    assert.deepEqual(readEmployerAliases(file), { status: 'missing', aliases: {} });
    writeFileSync(file, JSON.stringify({ Northwind: ['Northwind', 'נורת׳וינד', 'northwind'] }));
    assert.deepEqual(readEmployerAliases(file), { status: 'loaded', aliases: { northwind: ['northwind', 'נורת׳וינד'] } });
    writeFileSync(file, JSON.stringify({ northwind: [12] }));
    assert.deepEqual(readEmployerAliases(file), { status: 'invalid', aliases: {} });
    assert.deepEqual(localEmployerAliases(), { status: 'missing', aliases: {} });
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});
