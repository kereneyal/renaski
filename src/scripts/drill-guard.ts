import '../env-load';
import { readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { drillDatabaseVerdict } from '../drill-database';
import { localPaths } from '../local/data-dir';
import { parseDbState } from '../local/db-state';
import { installDataDirs } from '../local/desktop-mode';

/*
 * The first import of every drill that opens the database (ADR 1070). It runs
 * before `config.ts` can fill an empty DATABASE_URL from an install's db.json,
 * reads the environment as the drill was given it, and stops the process —
 * before any module of the drill opens a connection — unless the database is
 * a temporary one or the one RENASKI_DRILL_DATABASE names. `drill-database.ts`
 * holds the rule; this file only asks the file system.
 */

function realpath(dir: string): string | null {
  try {
    return realpathSync(dir);
  } catch {
    return null;
  }
}

function portOf(dataDir: string): number | null {
  try {
    return parseDbState(readFileSync(localPaths(dataDir).state, 'utf8'))?.port ?? null;
  } catch {
    return null;
  }
}

const env = process.env;
const installEnv = { ...env, APPLYPACK_DATA_DIR: undefined };
const installs = installDataDirs(process.platform, installEnv, os.homedir()).map((dir) => ({ dir, port: portOf(dir) }));
const tempRoots = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
  .map((d) => realpath(d))
  .filter((d): d is string => d !== null);

const verdict = drillDatabaseVerdict({ env, installs, tempRoots, realpath, portOf });
if (!verdict.ok) {
  process.stderr.write(`drill refused — it may not open this database:\n${verdict.problems.map((p) => `  - ${p}`).join('\n')}\n`);
  process.exit(2);
}
process.stdout.write(`drill database: ${verdict.target} (${verdict.kind})\n`);
