import '../env-load';
import { drillDatabaseVerdict } from '../drill-database';
import { DISPOSABLE_TOKEN_ENV } from '../isolation/identity';
import { verifyDatabaseIdentitySync } from '../isolation/probe';
import { installDatabases, portOfDataDir, realpathOrNull, temporaryRoots } from './install-facts';

/*
 * The check every drill and measurement script passes before its own code
 * runs (ADR 1070, ADR 1077). First the rule on names and folders
 * (drill-database.ts), then the server's own answers: a temporary drill's
 * database is the cluster inside its own temporary data folder; any other is
 * the database scripts/disposable-db.ts marked for this run. Either way, the
 * server is no install's: not its port, its data directory or its system
 * identifier. Stops the process (exit 2) before any module of the script opens
 * a connection.
 */
export function guardDrillDatabase(env: NodeJS.ProcessEnv = process.env): void {
  const installs = installDatabases(env);
  const verdict = drillDatabaseVerdict({ env, installs, tempRoots: temporaryRoots(), realpath: realpathOrNull, portOf: portOfDataDir });
  if (!verdict.ok) refuse(verdict.problems);
  const url = env.DATABASE_URL!.trim();
  const mode = verdict.kind === 'temporary'
    ? ({ kind: 'isolated-run', runRoot: env.APPLYPACK_DATA_DIR!.trim() } as const)
    : ({ kind: 'disposable', token: env[DISPOSABLE_TOKEN_ENV] } as const);
  const identity = verifyDatabaseIdentitySync(url, mode, env);
  if (!identity.ok) refuse(identity.problems);
  process.stdout.write(`drill database: ${verdict.target} (${verdict.kind}, identity checked)\n`);
}

function refuse(problems: readonly string[]): never {
  process.stderr.write(`drill refused — it may not open this database:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
  process.exit(2);
}
