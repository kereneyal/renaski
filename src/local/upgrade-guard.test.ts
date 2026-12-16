import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRE_UPGRADE_KEEP, judgeMigrations, preUpgradeDrop, preUpgradeFile, refusal, type AppliedMigration } from './upgrade-guard';

const ok = (name: string): AppliedMigration => ({ name, finished: true, rolledBack: false });

test('upgrade guard: an empty history is a first run', () => {
  assert.deepEqual(judgeMigrations(['a', 'b'], []), { kind: 'fresh' });
});

test('upgrade guard: every migration applied is current', () => {
  assert.deepEqual(judgeMigrations(['a', 'b'], [ok('a'), ok('b')]), { kind: 'current' });
});

test('upgrade guard: carried migrations not applied are an upgrade, and say how many exist', () => {
  assert.deepEqual(judgeMigrations(['a', 'b', 'c'], [ok('a')]), { kind: 'upgrade', pending: ['b', 'c'], applied: 1 });
});

test('upgrade guard: a migration the app does not carry is a downgrade and is refused', () => {
  const state = judgeMigrations(['a'], [ok('a'), ok('z')]);
  assert.deepEqual(state, { kind: 'newer', unknown: ['z'] });
  assert.match(refusal(state) ?? '', /newer version/);
});

test('upgrade guard: a migration that started and never finished stops everything', () => {
  const state = judgeMigrations(['a', 'b'], [ok('a'), { name: 'b', finished: false, rolledBack: false }]);
  assert.deepEqual(state, { kind: 'interrupted', failed: ['b'] });
  assert.match(refusal(state) ?? '', /half changed/);
});

test('upgrade guard: an interrupted step outranks a newer one, and a rolled-back step is pending again', () => {
  assert.equal(judgeMigrations(['a'], [ok('z'), { name: 'a', finished: false, rolledBack: false }]).kind, 'interrupted');
  assert.deepEqual(judgeMigrations(['a', 'b'], [ok('a'), { name: 'b', finished: false, rolledBack: true }]), { kind: 'upgrade', pending: ['b'], applied: 1 });
});

test('upgrade guard: only a downgrade or an interrupted update refuses; the refusal never names a migration', () => {
  assert.equal(refusal({ kind: 'current' }), null);
  assert.equal(refusal({ kind: 'fresh' }), null);
  assert.equal(refusal({ kind: 'upgrade', pending: ['x'], applied: 1 }), null);
  assert.doesNotMatch(refusal({ kind: 'newer', unknown: ['20991231_secret_name'] }) ?? '', /secret_name/);
});

test('upgrade guard: the copy before an update is named by time and only the newest few stay', () => {
  assert.equal(preUpgradeFile(new Date('2026-11-24T10:20:30.456Z')), 'pre-upgrade-20261124T102030.jcbk');
  const names = ['pre-upgrade-20261101T000000.jcbk', 'pre-upgrade-20261102T000000.jcbk', 'pre-upgrade-20261103T000000.jcbk', 'pre-upgrade-20261104T000000.jcbk', '2026-11-04.jcbk', 'notes.txt'];
  assert.equal(PRE_UPGRADE_KEEP, 3);
  assert.deepEqual(preUpgradeDrop(names), ['pre-upgrade-20261101T000000.jcbk']);
});
