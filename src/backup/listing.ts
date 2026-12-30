import type { BackupHeader } from './format';

/*
 * The backups this computer holds, as the "Your data" page lists them
 * (ADR 1082). Pure: `backup/files.ts` reads each file's header and hands the
 * facts here. Nothing in a header is personal (table names and counts), and
 * nothing here opens a file or needs the key.
 *
 * Two folders hold them, both in the data folder: `snapshots/` (the launcher's
 * daily copy and the copy before an upgrade, ADR 1005 / P1-5) and `backups/`
 * (one made by hand, here or with `npm run backup`, and the copy a restore
 * takes first).
 */

export const BACKUP_FOLDERS = ['snapshots', 'backups'] as const;
export type BackupFolder = (typeof BACKUP_FOLDERS)[number];

export type BackupKind = 'daily' | 'pre-upgrade' | 'pre-restore' | 'manual' | 'chosen';

const DAILY = /^\d{4}-\d{2}-\d{2}\.jcbk$/;
const PRE_UPGRADE = /^pre-upgrade-[\w.-]+\.jcbk$/;
const PRE_RESTORE = /^pre-restore-[\w.-]+\.jcbk$/;
const MANUAL = /^backup-[\w.-]+\.jcbk$/;
/** A file the person chose on the restore page, kept as received (ADR 1082). */
const CHOSEN = /^chosen-[\w.-]+\.jcbk$/;

/** What made a file, read off its name; null for anything that is not one of ours. */
export function backupKind(folder: BackupFolder, name: string): BackupKind | null {
  if (folder === 'snapshots') {
    if (DAILY.test(name)) return 'daily';
    if (PRE_UPGRADE.test(name)) return 'pre-upgrade';
    return null;
  }
  if (PRE_RESTORE.test(name)) return 'pre-restore';
  if (MANUAL.test(name)) return 'manual';
  if (CHOSEN.test(name)) return 'chosen';
  return null;
}

/** The name a backup made by hand takes, the same one `npm run backup` writes. */
export function manualBackupName(now: Date): string {
  return `backup-${now.toISOString().replace(/[:.]/g, '-')}.jcbk`;
}

/** The name a file chosen on the restore page is kept under. */
export function chosenBackupName(now: Date): string {
  return `chosen-${now.toISOString().replace(/[:.]/g, '-')}.jcbk`;
}

/** What `files.ts` read about one file. */
export interface BackupFileFacts {
  folder: BackupFolder;
  name: string;
  size: number;
  modifiedAt: Date;
  /** Null when the header could not be read; `problem` then says why. */
  header: BackupHeader | null;
  problem: string | null;
}

export type KeyMatch = 'this-computer' | 'another-key' | 'no-key-here';

export interface BackupEntry {
  /** `folder/name`: how a later action names the file. Never a path. */
  id: string;
  kind: BackupKind;
  createdAt: Date;
  size: number;
  rows: number | null;
  tables: number | null;
  schema: string | null;
  /** Whether this install's database is at the same migration. */
  sameSchema: boolean | null;
  key: KeyMatch | null;
  problem: string | null;
}

/**
 * The files as the page lists them, newest first. A file whose name is not
 * ours is left out; one whose header cannot be read is listed with why, never
 * hidden: a person looking for a backup should see the one that is broken.
 */
export function backupList(files: readonly BackupFileFacts[], here: { keyId: string | null; schema: string | null }): BackupEntry[] {
  const entries: BackupEntry[] = [];
  for (const file of files) {
    const kind = backupKind(file.folder, file.name);
    if (!kind) continue;
    const header = file.header;
    const created = header ? new Date(header.createdAt) : null;
    entries.push({
      id: `${file.folder}/${file.name}`,
      kind,
      createdAt: created && !Number.isNaN(created.getTime()) ? created : file.modifiedAt,
      size: file.size,
      rows: header ? header.tables.reduce((n, t) => n + t.rows, 0) : null,
      tables: header ? header.tables.length : null,
      schema: header?.schema ?? null,
      sameSchema: header && here.schema ? header.schema === here.schema : null,
      key: header ? (here.keyId === null ? 'no-key-here' : header.keyId === here.keyId ? 'this-computer' : 'another-key') : null,
      problem: file.problem,
    });
  }
  return entries.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * A listed id back into its folder and name, or null. The only way a request
 * names a file: anything that is not exactly one of our names in one of our
 * two folders (a separator, `..`, another extension) is refused.
 */
export function parseBackupId(id: unknown): { folder: BackupFolder; name: string } | null {
  if (typeof id !== 'string') return null;
  const slash = id.indexOf('/');
  if (slash < 0) return null;
  const folder = id.slice(0, slash);
  const name = id.slice(slash + 1);
  if (folder !== 'snapshots' && folder !== 'backups') return null;
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return null;
  return backupKind(folder, name) ? { folder, name } : null;
}

/**
 * Whether Today reminds the person to keep the recovery code: once a backup
 * exists (the key was made with the first one), until they say they have
 * kept it. Read from the folder listing alone, so opening Today asks no
 * secret store and starts no process.
 */
export function remindRecoveryCode(input: { backups: number; dismissed: boolean }): boolean {
  return input.backups > 0 && !input.dismissed;
}

/** The tag in `AppSettings.welcomeSkipped` that records "I kept the code" (no migration: ADR 1082). */
export const RECOVERY_REMINDER_DONE = 'backup-code-reminder';
