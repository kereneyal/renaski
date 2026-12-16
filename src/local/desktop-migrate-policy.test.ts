import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SNAPSHOT_MAX_AGE_MS,
  expectedPending,
  migrateStopMessage,
  needsSnapshot,
  parseMigrateReport,
  schemaMethod,
  scrubSecrets,
  writeRefusal,
  type WriteCheck,
} from './desktop-migrate-policy';
import { judgeMigrations } from './upgrade-guard';

const NOW = new Date('2026-12-03T20:00:00Z');
const row = (name: string, finished = true, rolledBack = false) => ({ name, finished, rolledBack });
const fresh = { path: '/data/snapshots/pre-upgrade-x.jcbk', size: 1024, modifiedAt: new Date(NOW.getTime() - 60_000) };
const base = (over: Partial<WriteCheck>): WriteCheck => ({ pending: ['b'], expected: ['b'], ledgerRows: 1, otherTables: ['job'], snapshot: fresh, now: NOW, ...over });

test('schemaMethod: the runner in every mode (ADR 1071); desktop checks, every other start applies; no folder stops', () => {
  assert.equal(schemaMethod(true, true), 'runner-check');
  assert.equal(schemaMethod(true, false), 'refuse');
  assert.equal(schemaMethod(false, true), 'runner-apply');
  assert.equal(schemaMethod(false, false), 'refuse');
});

test('expectedPending: carried minus finished, rolled back counts as not applied', () => {
  assert.deepEqual(expectedPending(['c', 'a', 'b'], [row('a'), row('b', true, true)]), ['b', 'c']);
  assert.deepEqual(expectedPending(['a'], [row('a')]), []);
});

test('expectedPending agrees with the guard on what an upgrade applies', () => {
  const carried = ['1', '2', '3'];
  const rows = [row('1')];
  const state = judgeMigrations(carried, rows);
  assert.equal(state.kind, 'upgrade');
  assert.deepEqual(expectedPending(carried, rows), state.kind === 'upgrade' ? state.pending : []);
});

test('needsSnapshot: something to apply over a database with a history', () => {
  assert.equal(needsSnapshot(['a'], [row('z')]), true);
  assert.equal(needsSnapshot(['a'], [row('z', true, true)]), true, 'rolled-back rows are a history too');
  assert.equal(needsSnapshot(['a'], []), false, 'a first run');
  assert.equal(needsSnapshot([], [row('z')]), false, 'nothing to apply');
});

test('writeRefusal: allowed with the expected plan and a fresh copy', () => {
  assert.equal(writeRefusal(base({})), null);
  assert.equal(writeRefusal(base({ pending: [], expected: ['x'], snapshot: null })), null, 'nothing to write');
});

test('writeRefusal: a plan the guard did not expect is refused', () => {
  assert.equal(writeRefusal(base({ pending: ['b', 'c'] })), 'plan-differs');
  assert.equal(writeRefusal(base({ pending: ['c'] })), 'plan-differs');
});

test('writeRefusal: a database with anything in it needs a present, recent copy', () => {
  assert.equal(writeRefusal(base({ snapshot: null })), 'no-snapshot');
  assert.equal(writeRefusal(base({ snapshot: null, ledgerRows: 0 })), 'no-snapshot', 'tables without a ledger history still hold data');
  assert.equal(writeRefusal(base({ snapshot: { ...fresh, size: null, modifiedAt: null } })), 'snapshot-missing');
  assert.equal(writeRefusal(base({ snapshot: { ...fresh, size: 0 } })), 'snapshot-missing');
  assert.equal(writeRefusal(base({ snapshot: { ...fresh, modifiedAt: new Date(NOW.getTime() - SNAPSHOT_MAX_AGE_MS - 1) } })), 'snapshot-stale');
  assert.equal(writeRefusal(base({ snapshot: { ...fresh, modifiedAt: new Date(NOW.getTime() + 60_000) } })), 'snapshot-stale');
});

test('writeRefusal: an empty database is a first run and needs no copy', () => {
  assert.equal(writeRefusal(base({ ledgerRows: 0, otherTables: [], snapshot: null })), null);
});

test('parseMigrateReport: the last JSON line, else an error', () => {
  assert.deepEqual(parseMigrateReport('noise\n{"ok":true,"applied":3}\n'), { ok: true, applied: 3 });
  assert.deepEqual(parseMigrateReport(''), { ok: false, kind: 'error', code: 'no-report' });
  assert.deepEqual(parseMigrateReport('Segmentation fault'), { ok: false, kind: 'error', code: 'no-report' });
});

test('migrateStopMessage: names and codes only, the copy named, null when it ran', () => {
  assert.equal(migrateStopMessage({ ok: true, applied: 0 }, null), null);
  const failed = migrateStopMessage({ ok: false, kind: 'failed', migration: '20261203000000_x', code: '22012' }, '/d/snapshots/pre-upgrade-1.jcbk');
  assert.match(failed ?? '', /20261203000000_x/);
  assert.match(failed ?? '', /22012/);
  assert.match(failed ?? '', /pre-upgrade-1\.jcbk/);
  // A name or code that is not a plain identifier is not echoed.
  const odd = migrateStopMessage({ ok: false, kind: 'failed', migration: "x'; DROP", code: 'postgresql://u:p@h/db' }, null);
  assert.doesNotMatch(odd ?? '', /DROP|postgresql/);
  for (const report of [
    { ok: false as const, kind: 'refused' as const, refusals: [{ kind: 'unknown', migration: 'n' }] },
    { ok: false as const, kind: 'not-allowed' as const, reason: 'no-snapshot' as const },
    { ok: false as const, kind: 'lock-timeout' as const },
    { ok: false as const, kind: 'error' as const, code: 'ECONNREFUSED' },
  ]) {
    assert.match(migrateStopMessage(report, null) ?? '', /^Renaski /);
  }
});

test('scrubSecrets: the address and its password never pass', () => {
  const url = 'postgresql://renaski:s3cr%2Ft-pw@127.0.0.1:5433/renaski?schema=public';
  const text = `connect failed for ${url}; password s3cr/t-pw; also postgres://other:pw@x/y`;
  const out = scrubSecrets(text, url);
  assert.doesNotMatch(out, /s3cr/);
  assert.doesNotMatch(out, /other:pw/);
});
