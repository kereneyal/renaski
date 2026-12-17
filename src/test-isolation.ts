import os from 'node:os';
import path from 'node:path';
import { drillTarget } from './drill-database';
import { installDataDirs } from './local/desktop-mode';
import { PREFERRED_PORT } from './local/db-state';

/*
 * Tests are isolated from external secret stores, data folders and databases,
 * so that a test run cannot cause side effects outside itself.
 *
 * A process is under test isolation when the Node test runner started it
 * (`NODE_TEST_CONTEXT`, set in every test file's process and inherited by
 * what it spawns) or when the test bootstrap said so (`RENASKI_TEST_ISOLATION`).
 * Under isolation:
 *   - the secret store is memory, always; asking for another one fails;
 *   - no native secret store (the macOS Keychain's `security`) is ever run;
 *   - no file or sealed store opens inside a real install's data folder;
 *   - `.env` is not read, and no database is inferred from a data folder;
 *   - the database client refuses every use unless the test database was
 *     declared by name (`RENASKI_TEST_DATABASE=host:port/name`), and never
 *     accepts the built-in database's port or a production database's name.
 * A breach throws TestIsolationError and marks the process failed, so a
 * caller that swallows the error cannot hide it.
 */

export const TEST_ISOLATION_ENV = 'RENASKI_TEST_ISOLATION';
export const TEST_DATABASE_ENV = 'RENASKI_TEST_DATABASE';
/** What DATABASE_URL holds under isolation when no test database was declared: nothing answers it, and the client refuses it. */
export const NO_TEST_DATABASE_URL = 'postgresql://renaski-test-isolation@no-test-database.invalid:1/renaski_no_test_database';

/** The names production databases use: the built-in one (`db-state.ts`), `.env.example`'s, and docker-compose's. */
const PRODUCTION_DATABASE_NAMES = new Set(['postgres', 'applypack', 'jobhunter']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SECRET_STORE_ENV = 'APPLYPACK_SECRET_STORE';

export class TestIsolationError extends Error {
  constructor(message: string) {
    super(`test isolation: ${message}`);
    this.name = 'TestIsolationError';
  }
}

export function testIsolationActive(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[TEST_ISOLATION_ENV] === '1' || Boolean(env.NODE_TEST_CONTEXT);
}

/** Throws, and marks the process failed: a caller that catches the error still fails the test file. */
export function failIsolation(message: string): never {
  const err = new TestIsolationError(message);
  process.exitCode = 1;
  process.stderr.write(`${err.message}\n`);
  throw err;
}

/** The data folders a real install of this user keeps: the legacy one and both desktop profiles' (ADR 1070's list). Paths only; nothing is read. Pure. */
export function productionDataDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  return installDataDirs(platform, { APPDATA: env.APPDATA, LOCALAPPDATA: env.LOCALAPPDATA, XDG_DATA_HOME: env.XDG_DATA_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }, home);
}

/** Whether `file` is inside, or is, one of those folders. Case is ignored where the file system ignores it. Pure. */
export function inProductionDataDir(file: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const fold = (s: string): string => (platform === 'linux' ? s : s.toLowerCase());
  const target = fold(p.resolve(file));
  return productionDataDirs(platform, env, home).some((dir) => {
    const root = fold(p.resolve(dir));
    return target === root || target.startsWith(root + p.sep);
  });
}

/** Why `url` may not be a test's database, or null. Never the value itself in the reason. Pure. */
export function testDatabaseProblem(url: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string | null {
  if (url === NO_TEST_DATABASE_URL) return `no test database was declared; set ${TEST_DATABASE_ENV}=host:port/name for a throwaway database, or pass the code a mock`;
  const target = drillTarget(url);
  if (!target) return 'DATABASE_URL is not a postgres URL';
  if (LOOPBACK.has(target.host) && target.port === PREFERRED_PORT) return `port ${PREFERRED_PORT} on this machine is the built-in Renaski database`;
  if (PRODUCTION_DATABASE_NAMES.has(target.name.toLowerCase())) return `database "${target.name}" is a production database name; a test database has a name of its own`;
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // keep the raw text
  }
  const socketDir = (() => {
    try {
      return new URL(url).searchParams.get('host');
    } catch {
      return null;
    }
  })();
  if ((socketDir && inProductionDataDir(socketDir, platform, env, home)) || productionDataDirs(platform, env, home).some((dir) => decoded.includes(dir))) {
    return 'DATABASE_URL points into a real Renaski data folder';
  }
  const declared = env[TEST_DATABASE_ENV]?.trim().toLowerCase();
  if (!declared) return `DATABASE_URL was not declared as a test database; set ${TEST_DATABASE_ENV}=${target.text}`;
  if (declared !== target.text) return `DATABASE_URL is not the declared test database (${TEST_DATABASE_ENV})`;
  return null;
}

/**
 * The test bootstrap (`src/test-isolation-bootstrap.mjs`, loaded by `npm test`)
 * and every isolated process that loads config.ts: isolation on, the memory
 * store, and a DATABASE_URL that is either absent or a declared test database.
 */
export function enforceTestIsolation(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home: string = os.homedir()): void {
  env[TEST_ISOLATION_ENV] = '1';
  const store = env[SECRET_STORE_ENV]?.trim().toLowerCase();
  if (store && store !== 'memory') failIsolation(`${SECRET_STORE_ENV}=${store} was asked for; tests use the memory store only`);
  env[SECRET_STORE_ENV] = 'memory';
  const url = env.DATABASE_URL?.trim();
  if (url && url !== NO_TEST_DATABASE_URL) {
    const problem = testDatabaseProblem(url, env, platform, home);
    if (problem) failIsolation(problem);
  }
}

/** The database client a test gets when no test database was declared: every use fails. */
export function refusingDatabaseClient<T extends object>(): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      // Promise checks and inspection, not a use.
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
      return failIsolation(`the database client was used (${String(prop)}) with no test database; pass a mock, or declare ${TEST_DATABASE_ENV}`);
    },
  });
}

/**
 * What the launcher may do under test isolation (the launcher is a child process with its own
 * data folder, lock, Postgres cluster and services; `src/local/launcher.ts` calls this before
 * anything else). `start` and `db` never run: a test starts nothing. `stop` runs only on a data
 * folder inside the system's temporary folder, never a production one. Path computation only;
 * nothing is read. Null when allowed, or when isolation is off. Pure.
 */
export function launcherIsolationProblem(
  command: string,
  dataDir: string,
  tmp: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string,
): string | null {
  if (!testIsolationActive(env)) return null;
  if (command !== 'stop') return `the launcher does not run "${command}" under test isolation; a test starts no database, service or folder`;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const fold = (s: string): string => (platform === 'linux' ? s : s.toLowerCase());
  const target = fold(p.resolve(dataDir));
  const temp = fold(p.resolve(tmp));
  // Inside the temporary folder it is scratch by construction: no real install lives there. Outside it, a
  // production folder (under the real home) is named as such; anything else is refused all the same.
  if (target === temp || target.startsWith(temp + p.sep)) return null;
  if (inProductionDataDir(dataDir, platform, env, home)) return 'the launcher refuses a production data folder under test isolation';
  return 'the launcher stops only a data folder inside the temporary folder under test isolation';
}
