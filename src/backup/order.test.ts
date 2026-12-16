import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertOrder } from './order';

test('a table is inserted after every table it points at', () => {
  const { order, cyclic } = insertOrder(['job', 'company', 'job_stage_event', 'profile'], [
    { from: 'job', to: 'company' },
    { from: 'job_stage_event', to: 'job' },
    { from: 'job', to: 'profile' },
  ]);
  assert.deepEqual(cyclic, []);
  for (const [child, parent] of [['job', 'company'], ['job_stage_event', 'job'], ['job', 'profile']]) assert.ok(order.indexOf(child!) > order.indexOf(parent!), `${child} after ${parent}`);
});

test('a self-reference is no cycle; a loop between tables is reported, last', () => {
  assert.deepEqual(insertOrder(['a'], [{ from: 'a', to: 'a' }]), { order: ['a'], cyclic: [] });
  assert.deepEqual(insertOrder(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]), { order: ['c', 'a', 'b'], cyclic: ['a', 'b'] });
});

test('a key to a table outside the backup is ignored', () => {
  assert.deepEqual(insertOrder(['a'], [{ from: 'a', to: 'elsewhere' }]).order, ['a']);
});
