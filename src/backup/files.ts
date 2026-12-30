import fs from 'node:fs';
import path from 'node:path';
import { dumpDatabase } from './database';
import { BackupFormatError, headerSpan, keyId, readHeaderPrefix, sealBackup } from './format';
import { backupKey } from './key';
import { MAX_RESTORE_FILE_BYTES } from './restore-plan';
import { BACKUP_FOLDERS, backupKind, chosenBackupName, manualBackupName, parseBackupId, type BackupFileFacts } from './listing';
import type { prisma } from '../db';

/*
 * The backup files of one data folder (ADR 1082): listed by their headers,
 * and one made by hand. A list reads the first bytes of each file and never
 * its rows; a link is never followed, and nothing here deletes a file.
 */

const PREFIX_BYTES = 10;

function readPrefix(file: string, size: number): { prefix: Buffer; size: number } {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const head = Buffer.alloc(PREFIX_BYTES);
    const got = fs.readSync(fd, head, 0, PREFIX_BYTES, 0);
    const span = headerSpan(head.subarray(0, got));
    const prefix = Buffer.alloc(Math.min(span, size));
    fs.readSync(fd, prefix, 0, prefix.length, 0);
    return { prefix, size };
  } finally {
    fs.closeSync(fd);
  }
}

/** Every file of ours in the two folders, with its header or why it has none. */
export function listBackupFiles(dataDir: string): BackupFileFacts[] {
  const found: BackupFileFacts[] = [];
  for (const folder of BACKUP_FOLDERS) {
    const dir = path.join(dataDir, folder);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!backupKind(folder, name)) continue;
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      const base = { folder, name, size: stat.size, modifiedAt: stat.mtime };
      try {
        const { prefix, size } = readPrefix(file, stat.size);
        found.push({ ...base, header: readHeaderPrefix(prefix, size).header, problem: null });
      } catch (err) {
        found.push({ ...base, header: null, problem: err instanceof BackupFormatError ? err.message : 'the file could not be read' });
      }
    }
  }
  return found;
}

/**
 * One listed backup, whole, by its id (`folder/name`): the id is parsed, never
 * joined as given, and a link is not followed. Null when it is not one of ours.
 */
export function readBackupFile(dataDir: string, id: unknown): { bytes: Buffer | null; facts: BackupFileFacts } | null {
  const parsed = parseBackupId(id);
  if (!parsed) return null;
  const file = path.join(dataDir, parsed.folder, parsed.name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  // Too large to restore from the page: only its header is read, and `bytes` is null (ADR 1082).
  if (stat.size > MAX_RESTORE_FILE_BYTES) {
    const base = { folder: parsed.folder, name: parsed.name, size: stat.size, modifiedAt: stat.mtime };
    try {
      const { prefix, size } = readPrefix(file, stat.size);
      return { bytes: null, facts: { ...base, header: readHeaderPrefix(prefix, size).header, problem: null } };
    } catch (err) {
      return { bytes: null, facts: { ...base, header: null, problem: err instanceof BackupFormatError ? err.message : 'the file could not be read' } };
    }
  }
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const bytes = fs.readFileSync(fd);
    const base = { folder: parsed.folder, name: parsed.name, size: bytes.length, modifiedAt: stat.mtime };
    try {
      return { bytes, facts: { ...base, header: readHeaderPrefix(bytes, bytes.length).header, problem: null } };
    } catch (err) {
      return { bytes, facts: { ...base, header: null, problem: err instanceof BackupFormatError ? err.message : 'the file could not be read' } };
    }
  } finally {
    fs.closeSync(fd);
  }
}

export type ChosenRefusal = 'not-a-backup' | 'disk';

/**
 * Keep a backup file the person chose on the restore page in `backups/` (ADR
 * 1082), so it takes exactly the path a listed backup takes. Only a file whose
 * clear header reads as a backup is kept; its rows are checked when it is
 * restored, with the key. Nothing is kept when the disk cannot hold it.
 */
export function saveChosenBackup(dataDir: string, bytes: Buffer, now: Date): { id: string } | { refused: ChosenRefusal } {
  try {
    readHeaderPrefix(bytes, bytes.length);
  } catch {
    return { refused: 'not-a-backup' };
  }
  const free = freeBytesAt(dataDir);
  if (free !== null && free < bytes.length) return { refused: 'disk' };
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = chosenBackupName(now);
  const file = path.join(dir, name);
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
  return { id: `backups/${name}` };
}

/** Remove a file chosen on the restore page. Only that kind: a backup the app made is never deleted here. */
export function discardChosenBackup(dataDir: string, id: unknown): boolean {
  const parsed = parseBackupId(id);
  if (!parsed || backupKind(parsed.folder, parsed.name) !== 'chosen') return false;
  const file = path.join(dataDir, parsed.folder, parsed.name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;
  fs.rmSync(file);
  return true;
}

/** Free bytes on the disk the data folder is on, or null when the system will not say. */
export function freeBytesAt(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/** The key id this computer would open a file with, or null when no key was made here. */
export function keyIdOf(key: Buffer | null): string | null {
  return key ? keyId(key) : null;
}

/** A backup made now, by hand, into `backups/`: written beside its final name and renamed into place. */
export async function writeManualBackup(db: typeof prisma, dataDir: string, now: Date): Promise<{ name: string; rows: number; tables: number; keyCreated: boolean }> {
  const { key, created } = await backupKey();
  const dump = await dumpDatabase(db);
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = manualBackupName(now);
  const target = path.join(dir, name);
  const tmp = `${target}.part`;
  fs.writeFileSync(tmp, sealBackup(dump.tables, { schema: dump.schema, migrations: dump.migrations, createdAt: now }, key), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, target);
  return { name, rows: dump.tables.reduce((n, t) => n + t.rows.length, 0), tables: dump.tables.length, keyCreated: created };
}
