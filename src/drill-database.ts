import path from 'node:path';
import { DATA_DIR_ENV } from './local/data-dir';
import { PREFERRED_PORT } from './local/db-state';

/*
 * Which database a drill may write to (ADR 1070). Pure: the caller passes the
 * environment as the process was given it — read BEFORE config.ts fills an
 * empty DATABASE_URL from db.json — and what the file system says.
 *
 * A drill runs only when both DATABASE_URL and APPLYPACK_DATA_DIR were given
 * explicitly, and then only on one of two kinds of database:
 *
 *  - a temporary one: the data folder lies under the system's temporary folder,
 *    its own db.json names the port the URL reaches, and the URL is loopback;
 *  - any other, when RENASKI_DRILL_DATABASE names it exactly as `host:port/name`
 *    — an opt-in that holds for that one database and no other (CI's service
 *    database says so in the workflow).
 *
 * Whatever the opt-in says, a drill never reaches an install's own data:
 * not a data folder an install keeps (legacy, Renaski Desktop, Renaski Desktop
 * Dev), not the port any of their db.json names, not the built-in database's
 * preferred port on this machine. Nothing here relies on a job count or a
 * database's name. The problems name host, port and database only — never a
 * user, a password or the URL itself.
 */

/** The opt-in for a database that is not temporary: its exact `host:port/name`. */
export const DRILL_DATABASE_ENV = 'RENASKI_DRILL_DATABASE';

export interface DrillDatabaseInput {
  /** The environment as given, before config.ts could fill DATABASE_URL from db.json. */
  env: NodeJS.ProcessEnv;
  /** Each data folder an install keeps (`desktop-mode.ts:installDataDirs`), with the port its db.json names, if one is readable. */
  installs: ReadonlyArray<{ dir: string; port: number | null }>;
  /** The system's temporary folders, real paths (`os.tmpdir()`, /tmp, /private/tmp …). */
  tempRoots: readonly string[];
  /** The real path of a folder, or null when it does not exist. */
  realpath(dir: string): string | null;
  /** The port the data folder's own db.json names, or null. */
  portOf(dataDir: string): number | null;
}

export type DrillDatabaseVerdict =
  | { ok: true; kind: 'temporary' | 'opted-in'; target: string }
  | { ok: false; problems: string[] };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** `host:port/name` of a postgres URL; null when it does not parse as one. */
export function drillTarget(url: string): { host: string; port: number; name: string; text: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') return null;
  const port = u.port ? Number(u.port) : 5432;
  const name = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const host = u.hostname.toLowerCase();
  if (!host || !name) return null;
  return { host, port, name, text: `${host}:${port}/${name}` };
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function drillDatabaseVerdict(input: DrillDatabaseInput): DrillDatabaseVerdict {
  const problems: string[] = [];
  const rawUrl = input.env.DATABASE_URL?.trim() ?? '';
  const rawDir = input.env[DATA_DIR_ENV]?.trim() ?? '';

  if (!rawUrl) problems.push('DATABASE_URL was not given: a drill never falls back to db.json, so name a throwaway database explicitly');
  if (!rawDir) problems.push(`${DATA_DIR_ENV} was not given: name the throwaway data folder explicitly`);
  const target = rawUrl ? drillTarget(rawUrl) : null;
  if (rawUrl && !target) problems.push('DATABASE_URL is not a postgres URL with a host and a database');

  const dir = rawDir ? (path.isAbsolute(rawDir) ? input.realpath(rawDir) ?? path.resolve(rawDir) : null) : null;
  if (rawDir && !path.isAbsolute(rawDir)) problems.push(`${DATA_DIR_ENV} must be an absolute path`);

  // The install's own data, whatever the opt-in says.
  const loopback = target ? LOOPBACK.has(target.host) : false;
  for (const install of input.installs) {
    const real = input.realpath(install.dir) ?? install.dir;
    if (dir && (inside(dir, real) || inside(real, dir))) problems.push(`${DATA_DIR_ENV} is an install's own data folder (${install.dir}), or inside or around one`);
    if (target && loopback && install.port !== null && target.port === install.port) {
      problems.push(`DATABASE_URL reaches port ${target.port} on this machine, the database of the install in ${install.dir}`);
    }
  }
  if (target && loopback && target.port === PREFERRED_PORT) {
    problems.push(`DATABASE_URL reaches port ${PREFERRED_PORT} on this machine, where an install's built-in database answers`);
  }
  if (problems.length > 0 || !target || !dir) return { ok: false, problems };

  const temporary = input.tempRoots.some((root) => inside(dir, root) && dir !== root) && loopback && input.portOf(dir) === target.port;
  if (temporary) return { ok: true, kind: 'temporary', target: target.text };

  const optIn = input.env[DRILL_DATABASE_ENV]?.trim() ?? '';
  if (optIn && optIn === target.text) return { ok: true, kind: 'opted-in', target: target.text };
  return {
    ok: false,
    problems: [
      optIn
        ? `${DRILL_DATABASE_ENV} names ${optIn}, but DATABASE_URL reaches ${target.text}: the opt-in holds for that one database only`
        : `${target.text} is not a temporary database (a data folder under the temporary folder whose own db.json names this port); to run on it anyway set ${DRILL_DATABASE_ENV}=${target.text}`,
    ],
  };
}
