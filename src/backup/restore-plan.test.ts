import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  diskEnough,
  isRefusal,
  isRestoreSchema,
  migrationChecksum,
  planRestore,
  previousSchemaName,
  releasedHistory,
  scratchSchemaName,
  structureMismatch,
  swapAction,
  type CarriedMigration,
  type PendingSwap,
} from './restore-plan';

const MIGRATIONS = path.resolve(__dirname, '..', '..', 'prisma', 'migrations');
const carried: CarriedMigration[] = fs
  .readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => ({ name: e.name, checksum: migrationChecksum(fs.readFileSync(path.join(MIGRATIONS, e.name, 'migration.sql'))) }))
  .sort((a, b) => a.name.localeCompare(b.name));

const fake = (names: string[]): CarriedMigration[] => names.map((name) => ({ name, checksum: `c-${name}` }));

describe('which backups this app can restore, and how (ADR 1082)', () => {
  it('a 2.64.x backup, which lists no history, is matched by its released record and restores at the same point', () => {
    const route = planRestore({ schema: '20261225220000_auto_scoring' }, carried);
    assert.ok(!isRefusal(route), JSON.stringify(route));
    assert.equal(route.evidence, 'released');
    assert.deepEqual(route.releases, ['2.64.0', '2.64.1']);
    assert.equal(route.base.length, 167);
    // This tree adds no migration after 2.64.1: a 2.64.x backup is "same"; a later migration makes it "forward".
    assert.equal(route.kind, carried.at(-1)!.name === '20261225220000_auto_scoring' ? 'same' : 'forward');
  });

  it('a 2.63.12 backup is brought forward through every migration after it', () => {
    const route = planRestore({ schema: '20261203150000_assisted_apply_foundation' }, carried);
    assert.ok(!isRefusal(route));
    assert.equal(route.kind, 'forward');
    assert.equal(route.base.length, 152);
    assert.equal(route.forward.length, carried.length - 152);
    assert.ok(route.forward.every((n) => n > route.point));
  });

  it('every released history is still carried byte for byte: a changed old migration would break those backups', () => {
    for (const point of ['20261203150000_assisted_apply_foundation', '20261225220000_auto_scoring']) {
      const record = releasedHistory(point)!;
      const here = new Map(carried.map((m) => [m.name, m.checksum]));
      for (const m of record.migrations) assert.equal(here.get(m.name), m.checksum, m.name);
    }
  });

  it('a backup that lists its history is held to it, checksum by checksum', () => {
    const app = fake(['a1', 'a2', 'a3']);
    assert.deepEqual(planRestore({ schema: 'a2', migrations: fake(['a1', 'a2']) }, app), {
      kind: 'forward',
      point: 'a2',
      base: ['a1', 'a2'],
      forward: ['a3'],
      evidence: 'listed',
      releases: [],
    });
    assert.deepEqual(planRestore({ schema: 'a2', migrations: [{ name: 'a1', checksum: 'other' }, { name: 'a2', checksum: 'c-a2' }] }, app), { code: 'checksum', migration: 'a1' });
    assert.deepEqual(planRestore({ schema: 'a2', migrations: fake(['a2']) }, app), { code: 'history-differs', migration: 'a1' });
    // A migration the app added later with an earlier name: the old database never had it, and the rebuilt one would.
    assert.deepEqual(planRestore({ schema: 'a3', migrations: fake(['a1', 'a3']) }, app), { code: 'history-differs', migration: 'a2' });
    assert.deepEqual(planRestore({ schema: 'a2', migrations: fake(['a1', 'a2', 'x9']) }, app), { code: 'history-differs', migration: 'x9' });
  });

  it('refuses a newer backup, a migration it does not carry, an unknown history and an empty one', () => {
    const app = fake(['a1', 'a2']);
    assert.deepEqual(planRestore({ schema: 'b1' }, app), { code: 'newer', point: 'b1', newest: 'a2' });
    assert.deepEqual(planRestore({ schema: 'a15' }, app), { code: 'unknown-migration', point: 'a15' });
    assert.deepEqual(planRestore({ schema: 'a1' }, app), { code: 'unknown-history', point: 'a1' });
    assert.deepEqual(planRestore({ schema: 'none' }, app), { code: 'empty-history' });
    assert.deepEqual(planRestore({ schema: '29991231000000_from_the_future' }, carried), { code: 'newer', point: '29991231000000_from_the_future', newest: carried.at(-1)!.name });
  });

  it('the rebuilt tables must be exactly the backup tables, with the columns every row carries', () => {
    const rebuilt = [
      { name: 'job', columns: ['id', 'title'] },
      { name: 'resume', columns: ['id'] },
    ];
    assert.deepEqual(structureMismatch(rebuilt, [{ name: 'job', rows: [{ id: 1, title: 'x' }] }, { name: 'resume', rows: [] }]), []);
    assert.deepEqual(structureMismatch(rebuilt, [{ name: 'job', rows: [{ id: 1, title: 'x', salary: 1 }] }, { name: 'resume', rows: [] }]), ['table job: columns differ (+salary)']);
    assert.deepEqual(structureMismatch(rebuilt, [{ name: 'job', rows: [{ id: 1 }] }, { name: 'resume', rows: [] }]), ['table job: columns differ (-title)']);
    assert.deepEqual(structureMismatch(rebuilt, [{ name: 'job', rows: [] }]), ['table resume is missing from the backup']);
    assert.deepEqual(structureMismatch(rebuilt, [{ name: 'job', rows: [] }, { name: 'resume', rows: [] }, { name: 'ghost', rows: [] }]), ['table ghost is not in the rebuilt schema']);
  });

  it('a start swaps once, finishes a swap that committed, and abandons anything it cannot account for', () => {
    const pending: PendingSwap = {
      v: 1,
      kind: 'restore',
      incoming: scratchSchemaName('ab12cd34'),
      outgoingAs: previousSchemaName(new Date('2026-12-28T21:00:00Z')),
      finalMigration: 'a2',
      stagedAt: '2026-12-28T21:00:00Z',
      backup: { createdAt: '2026-12-27T08:00:00Z', point: 'a1', rows: 3, evidence: 'released' },
    };
    assert.deepEqual(swapAction(pending, new Set(['public', pending.incoming])), { act: 'swap' });
    assert.deepEqual(swapAction(pending, new Set(['public', pending.outgoingAs])), { act: 'finish' });
    assert.deepEqual(swapAction(pending, new Set(['public'])), { act: 'abandon', why: 'incoming-missing' });
    assert.deepEqual(swapAction(pending, new Set(['public', pending.incoming, pending.outgoingAs])), { act: 'abandon', why: 'outgoing-taken' });
  });

  it('only names a restore makes are ever renamed or dropped', () => {
    assert.ok(isRestoreSchema(scratchSchemaName('ab12cd34')));
    assert.ok(isRestoreSchema(previousSchemaName(new Date())));
    for (const bad of ['public', 'renaski_restore_', 'renaski_restore_AB12CD34', 'renaski_restore_ab12; drop', 'pg_catalog', 'renaski_other_ab12cd34']) assert.equal(isRestoreSchema(bad), false, bad);
  });

  it('the disk check compares measured numbers only', () => {
    assert.equal(diskEnough(100, 100), true);
    assert.equal(diskEnough(99, 100), false);
    assert.equal(diskEnough(Number.NaN, 1), false);
  });
});
