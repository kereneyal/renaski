import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_FOLDERS, backupKind } from './listing';

/*
 * How many backups a data folder holds, by name alone (ADR 1082): what Today
 * asks for its reminder. A folder listing and nothing else: no file is
 * opened, no key or secret store is asked, no process is started. Kept apart
 * from `files.ts`, which reaches the database and the key.
 */
export function countBackups(dataDir: string): number {
  let n = 0;
  for (const folder of BACKUP_FOLDERS) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(dataDir, folder));
    } catch {
      continue; // no such folder yet: no backups in it
    }
    n += names.filter((name) => backupKind(folder, name)).length;
  }
  return n;
}
