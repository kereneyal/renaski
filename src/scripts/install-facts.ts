import { readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { localPaths } from '../local/data-dir';
import { parseDbState } from '../local/db-state';
import { installDataDirs } from '../local/desktop-mode';

/*
 * What this machine says about the Renaski installs on it: each data folder an
 * install keeps and the port its db.json names. Read-only, and it never imports
 * config.ts, so a guard can ask it before an empty DATABASE_URL is filled from
 * an install's db.json. Shared by drill-guard.ts and the route smoke.
 */

export function realpathOrNull(dir: string): string | null {
  try {
    return realpathSync(dir);
  } catch {
    return null;
  }
}

/** The port a data folder's own db.json names, or null. */
export function portOfDataDir(dataDir: string): number | null {
  try {
    return parseDbState(readFileSync(localPaths(dataDir).state, 'utf8'))?.port ?? null;
  } catch {
    return null;
  }
}

/** Every install's data folder (legacy, Renaski Desktop, Renaski Desktop Dev), whatever APPLYPACK_DATA_DIR says. */
export function installDatabases(env: NodeJS.ProcessEnv = process.env): Array<{ dir: string; port: number | null }> {
  const installEnv = { ...env, APPLYPACK_DATA_DIR: undefined };
  return installDataDirs(process.platform, installEnv, os.homedir()).map((dir) => ({ dir, port: portOfDataDir(dir) }));
}

/** The system's temporary folders, real paths. */
export function temporaryRoots(): string[] {
  return [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
    .map((d) => realpathOrNull(d))
    .filter((d): d is string => d !== null);
}

/** The ports the installs on this machine name, for the smoke guard. */
export function installPorts(env: NodeJS.ProcessEnv = process.env): number[] {
  return installDatabases(env).flatMap((i) => (i.port === null ? [] : [i.port]));
}
