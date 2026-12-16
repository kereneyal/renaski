import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newSpentRecord, readSpent, spend, spentStore } from './spent-authorizations';

const N1 = '3f9a1c7e5b2d8046a1e9c3b7f5d20864';
const N2 = '7c1e9a3f5b8d2046e1a9c7b3f5d0e286';
const D = '8d3b6e9a2c5f18b4e7a0d3c6f9b2e5a8d1c4f7b0e3a6d9c2f5b8e1a4d7c0f3b6';

test('spent record: a new record spends nothing, and each spending is remembered', () => {
  let t = newSpentRecord();
  assert.deepEqual(readSpent(t), { used: new Set(), problems: [] });
  t = spend(t, { nonce: N1, dmgSha256: D, at: '2026-11-25T10:00:00Z' });
  t = spend(t, { nonce: N2, dmgSha256: D, at: '2026-11-25T11:00:00Z' });
  assert.deepEqual([...readSpent(t).used].sort(), [N1, N2].sort());
  assert.throws(() => spend(t, { nonce: N1, dmgSha256: D, at: 'x' }), /already spent/);
});

test('spent record: a missing, damaged, edited or reordered record fails closed', () => {
  assert.match(readSpent(undefined).problems.join('|'), /does not exist/);
  assert.match(readSpent('').problems.join('|'), /no valid header/);
  assert.match(readSpent('{"format":"other"}\n').problems.join('|'), /no valid header/);
  const t = spend(spend(newSpentRecord(), { nonce: N1, dmgSha256: D, at: 'a' }), { nonce: N2, dmgSha256: D, at: 'b' });
  const lines = t.trim().split('\n');
  // Removing a spending (to use it again) breaks the chain.
  const removed = readSpent(`${[lines[0], lines[2]].join('\n')}\n`);
  assert.match(removed.problems.join('|'), /was edited/);
  assert.equal(removed.used.size, 0, 'a record that cannot be trusted reports nothing as spent, and the store refuses');
  assert.match(readSpent(`${[lines[0], lines[2], lines[1]].join('\n')}\n`).problems.join('|'), /was edited/);
  assert.match(readSpent(`${t}not json\n`).problems.join('|'), /damaged/);
  assert.match(readSpent(`${t}{"nonce":"short"}\n`).problems.join('|'), /not a spending/);
  const edited = t.replace(N1, N2);
  assert.match(readSpent(edited).problems.join('|'), /was edited|second time/);
  assert.throws(() => spend(undefined, { nonce: N1, dmgSha256: D, at: 'a' }), /does not exist/);
});

test('spent record: the store over a file throws on a record it cannot trust, so the pipeline step fails', () => {
  let file: string | undefined = newSpentRecord();
  const store = spentStore({ read: () => file, write: (t) => void (file = t), now: () => '2026-11-25T10:00:00Z' });
  store.consume(N1, D);
  assert.ok(store.used().has(N1));
  assert.throws(() => store.consume(N1, D), /already spent/);
  file = undefined;
  assert.throws(() => store.used(), /does not exist/);
});
