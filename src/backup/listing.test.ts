import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { preUpgradeFile } from '../local/upgrade-guard';
import { snapshotFile } from '../local/snapshots';
import type { BackupHeader } from './format';
import { backupKind, backupList, manualBackupName, parseBackupId, remindRecoveryCode, type BackupFileFacts } from './listing';

const header = (over: Partial<BackupHeader> = {}): BackupHeader => ({
  v: 2,
  createdAt: '2026-12-27T08:00:00.000Z',
  schema: '20261225220000_auto_scoring',
  keyId: 'aaaaaaaaaaaaaaaa',
  nonce: 'bm9uY2U=',
  tables: [
    { name: 'job', rows: 40, hash: 'x' },
    { name: 'resume', rows: 2, hash: 'y' },
  ],
  ...over,
});

const facts = (over: Partial<BackupFileFacts>): BackupFileFacts => ({
  folder: 'snapshots',
  name: '2026-12-27.jcbk',
  size: 1000,
  modifiedAt: new Date('2026-12-27T08:00:01Z'),
  header: header(),
  problem: null,
  ...over,
});

describe('the backups the Your data page lists (ADR 1082)', () => {
  it('knows every name the launcher, the CLI and this page write, and nothing else', () => {
    assert.equal(backupKind('snapshots', snapshotFile('2026-12-28')), 'daily');
    assert.equal(backupKind('snapshots', preUpgradeFile(new Date('2026-12-28T20:19:00Z'))), 'pre-upgrade');
    assert.equal(backupKind('backups', manualBackupName(new Date('2026-12-28T20:19:00.123Z'))), 'manual');
    assert.equal(backupKind('backups', 'pre-restore-2026-12-28T20-19-00-000Z.jcbk'), 'pre-restore');
    for (const [folder, name] of [
      ['snapshots', '2026-12-28'], // a day folder from before ADR 1005: not a file this page can use
      ['snapshots', 'backup-x.jcbk'],
      ['backups', '2026-12-28.jcbk'],
      ['backups', 'notes.txt'],
      ['backups', 'backup-x.jcbk.part'],
    ] as const) {
      assert.equal(backupKind(folder, name), null, `${folder}/${name}`);
    }
  });

  it('lists newest first, says whether this computer opens each, and whether it is at this version', () => {
    const list = backupList(
      [
        facts({}),
        facts({ folder: 'backups', name: 'backup-2026-12-28T10-00-00-000Z.jcbk', header: header({ createdAt: '2026-12-28T10:00:00.000Z', keyId: 'bbbbbbbbbbbbbbbb', schema: '20261201000000_older' }) }),
        facts({ folder: 'backups', name: 'stray.jcbk' }),
      ],
      { keyId: 'aaaaaaaaaaaaaaaa', schema: '20261225220000_auto_scoring' },
    );
    assert.deepEqual(
      list.map((e) => [e.id, e.kind, e.rows, e.key, e.sameSchema]),
      [
        ['backups/backup-2026-12-28T10-00-00-000Z.jcbk', 'manual', 42, 'another-key', false],
        ['snapshots/2026-12-27.jcbk', 'daily', 42, 'this-computer', true],
      ],
    );
  });

  it('a file whose header cannot be read is listed with the reason, never hidden', () => {
    const [entry] = backupList([facts({ header: null, problem: 'the backup file is cut short' })], { keyId: null, schema: null });
    assert.equal(entry?.problem, 'the backup file is cut short');
    assert.equal(entry?.rows, null);
    assert.equal(entry?.key, null);
    assert.equal(entry?.createdAt.toISOString(), '2026-12-27T08:00:01.000Z');
  });

  it('with no key on this computer, every readable file says so', () => {
    assert.equal(backupList([facts({})], { keyId: null, schema: null })[0]?.key, 'no-key-here');
  });

  it('a request names a file only as one of our names in one of our two folders', () => {
    assert.deepEqual(parseBackupId('snapshots/2026-12-27.jcbk'), { folder: 'snapshots', name: '2026-12-27.jcbk' });
    for (const bad of ['../secrets.json', 'snapshots/../db.json', 'snapshots/a/2026-12-27.jcbk', 'backups\\..\\x.jcbk', 'other/backup-x.jcbk', 'snapshots/', 'backups/backup-x.json', 42, null]) {
      assert.equal(parseBackupId(bad), null, String(bad));
    }
  });

  it('Today reminds about the recovery code once a backup exists, until the person says it is kept', () => {
    assert.equal(remindRecoveryCode({ backups: 0, dismissed: false }), false);
    assert.equal(remindRecoveryCode({ backups: 1, dismissed: false }), true);
    assert.equal(remindRecoveryCode({ backups: 3, dismissed: true }), false);
  });
});
