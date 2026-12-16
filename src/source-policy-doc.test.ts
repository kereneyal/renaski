import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * docs/source-policy.md is the spec's per-source record (§7.3): every kind of
 * source the schema knows has a row there, with how it is read and why it is
 * allowed. A new AtsType without one fails here, in the PR that adds it.
 */

function atsTypes(): string[] {
  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  const body = /enum AtsType \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? '';
  return body
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, '').trim())
    .filter((line) => /^[A-Z_]+$/.test(line));
}

test('every source kind has a row in the source policy', () => {
  const doc = readFileSync('docs/source-policy.md', 'utf8');
  const types = atsTypes();
  assert.ok(types.length > 30, 'the enum was read');
  const missing = types.filter((type) => !doc.includes(`| ${type} |`));
  assert.deepEqual(missing, [], 'add a row to docs/source-policy.md for each');
});
