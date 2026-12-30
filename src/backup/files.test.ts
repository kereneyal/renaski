import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discardChosenBackup, listBackupFiles, readBackupFile, saveChosenBackup } from './files';
import { newBackupKey, sealBackup } from './format';
import { backupKind } from './listing';
import { MAX_RESTORE_FILE_BYTES } from './restore-plan';

const sealed = () => sealBackup([{ name: 'job', rows: [{ id: 1 }] }], { schema: '20261225220000_auto_scoring', createdAt: new Date('2026-12-27T08:00:00Z') }, newBackupKey());

describe('a backup chosen on the restore page (ADR 1082)', () => {
  it('is kept in backups/ under its own kind, private, and listed like the others', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chosen-'));
    const saved = saveChosenBackup(dir, sealed(), new Date('2026-12-28T22:00:00Z'));
    assert.ok('id' in saved);
    assert.equal(saved.id, 'backups/chosen-2026-12-28T22-00-00-000Z.jcbk');
    assert.equal(backupKind('backups', saved.id.slice('backups/'.length)), 'chosen');
    const file = path.join(dir, saved.id);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(listBackupFiles(dir)[0]?.header?.schema, '20261225220000_auto_scoring');
    assert.ok(readBackupFile(dir, saved.id));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a backup over the limit is never read whole: only its header, and no bytes for a restore', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chosen-'));
    fs.mkdirSync(path.join(dir, 'backups'));
    const file = path.join(dir, 'backups', 'backup-2026-12-28T20-00-00-000Z.jcbk');
    fs.writeFileSync(file, sealed());
    fs.truncateSync(file, MAX_RESTORE_FILE_BYTES + 1); // sparse: the disk holds a few kilobytes
    const read = readBackupFile(dir, 'backups/backup-2026-12-28T20-00-00-000Z.jcbk');
    assert.ok(read);
    assert.equal(read.bytes, null);
    assert.equal(read.facts.header?.schema, '20261225220000_auto_scoring');
    assert.equal(read.facts.size, MAX_RESTORE_FILE_BYTES + 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a file that is not a backup is not kept at all', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chosen-'));
    assert.deepEqual(saveChosenBackup(dir, Buffer.from('PK\x03\x04 a zip, not a backup'), new Date()), { refused: 'not-a-backup' });
    const cut = sealed().subarray(0, 12);
    assert.deepEqual(saveChosenBackup(dir, cut, new Date()), { refused: 'not-a-backup' });
    assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('removing it removes only a chosen file, never a backup the app made, and never by a path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chosen-'));
    const saved = saveChosenBackup(dir, sealed(), new Date());
    assert.ok('id' in saved);
    fs.writeFileSync(path.join(dir, 'backups', 'backup-2026-12-28T20-00-00-000Z.jcbk'), sealed());
    assert.equal(discardChosenBackup(dir, 'backups/backup-2026-12-28T20-00-00-000Z.jcbk'), false);
    assert.equal(discardChosenBackup(dir, '../backups/x.jcbk'), false);
    assert.equal(discardChosenBackup(dir, saved.id), true);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')), ['backup-2026-12-28T20-00-00-000Z.jcbk']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
