import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { Client } from 'pg';
import { localPaths } from '../local/data-dir';
import { installDatabases } from '../scripts/install-facts';
import { identityVerdict, systemIdentifierFromControl, type IdentityMode, type IdentityVerdict, type InstallFacts, type ServerFacts } from './identity';

/*
 * The I/O behind identity.ts (ADR 1077): ask a database server what it is,
 * and this machine which installs it holds. Read-only on both sides: the
 * probe runs one SELECT in a read-only transaction, and an install is read
 * from its db.json and its cluster's pg_control file, never by connecting to
 * it. Test, smoke and drill code only; the application never imports this.
 */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PROBE_TIMEOUT_MS = 5_000;

const PROBE_SQL = `
  select inet_server_port() as port,
         current_setting('data_directory', true) as data_directory,
         (select system_identifier::text from pg_control_system()) as system_identifier,
         shobj_description((select oid from pg_database where datname = current_database()), 'pg_database') as marker`;

/** True when the URL names this machine: checked before any connection is opened. */
function urlIsLoopback(url: string): boolean {
  try {
    return LOOPBACK.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function realpathOr(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** The cluster's system identifier, read from its pg_control file: no connection to the install. */
function systemIdentifierOfDataDir(dataDir: string): string | null {
  try {
    return systemIdentifierFromControl(readFileSync(`${localPaths(dataDir).pgdata}/global/pg_control`).subarray(0, 8));
  } catch {
    return null;
  }
}

/** Every install on this machine, with its port and its cluster's identity. */
export function installFacts(env: NodeJS.ProcessEnv = process.env): InstallFacts[] {
  return installDatabases(env).map((i) => ({ ...i, systemIdentifier: systemIdentifierOfDataDir(i.dir) }));
}

/** What the server says about itself. Every value it will not give is null; the verdict decides what that means. */
export async function probeServer(url: string): Promise<ServerFacts> {
  const loopback = urlIsLoopback(url);
  const empty: ServerFacts = { port: null, dataDirectory: null, systemIdentifier: null, marker: null, loopback };
  // A server elsewhere is refused without being asked anything.
  if (!loopback) return empty;
  const client = new Client({ connectionString: url, connectionTimeoutMillis: PROBE_TIMEOUT_MS, statement_timeout: PROBE_TIMEOUT_MS });
  client.on('error', () => undefined);
  try {
    await client.connect();
    await client.query('begin transaction read only');
    let row: Record<string, unknown> | undefined;
    try {
      row = (await client.query(PROBE_SQL)).rows[0];
    } catch {
      // pg_control_system() is a superuser function; without it, ask for what remains.
      await client.query('rollback');
      await client.query('begin transaction read only');
      row = (await client.query(PROBE_SQL.replace("(select system_identifier::text from pg_control_system())", 'null'))).rows[0];
    }
    await client.query('rollback');
    return {
      loopback,
      port: typeof row?.port === 'number' ? row.port : row?.port == null ? null : Number(row.port),
      dataDirectory: typeof row?.data_directory === 'string' && row.data_directory !== '' ? row.data_directory : null,
      systemIdentifier: typeof row?.system_identifier === 'string' ? row.system_identifier : null,
      marker: typeof row?.marker === 'string' ? row.marker : null,
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Probe the server, then judge it. A connection that fails is a refusal too. */
async function verifyDatabaseIdentity(url: string, mode: IdentityMode, env: NodeJS.ProcessEnv = process.env): Promise<IdentityVerdict> {
  let server: ServerFacts;
  try {
    server = await probeServer(url);
  } catch {
    return { ok: false, problems: ['the database could not be reached to check what it is'] };
  }
  return identityVerdict({ mode, server, installs: installFacts(env), realpath: realpathOr });
}

/** Throws before any write unless the database is a disposable one, proven by the server's own answers. */
export async function assertDisposableIdentity(url: string, mode: IdentityMode, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const verdict = await verifyDatabaseIdentity(url, mode, env);
  if (!verdict.ok) throw new Error(`refusing to write: ${verdict.problems.join('; ')}`);
}

/**
 * The same check, for a caller that cannot wait (drill-guard.ts runs as an
 * import, before the drill's own code): the probe runs in a child Node
 * process and this one waits for its answer. The URL travels in the child's
 * environment, never on its command line.
 */
export function verifyDatabaseIdentitySync(url: string, mode: IdentityMode, env: NodeJS.ProcessEnv = process.env): IdentityVerdict & { unreachable?: boolean } {
  const pgPath = require.resolve('pg');
  const child = `
    const { Client } = require(${JSON.stringify(pgPath)});
    const c = new Client({ connectionString: process.env.RENASKI_PROBE_URL, connectionTimeoutMillis: ${PROBE_TIMEOUT_MS}, statement_timeout: ${PROBE_TIMEOUT_MS} });
    c.on('error', () => {});
    const sql = ${JSON.stringify(PROBE_SQL)};
    (async () => {
      await c.connect();
      await c.query('begin transaction read only');
      let row;
      try { row = (await c.query(sql)).rows[0]; }
      catch { await c.query('rollback'); await c.query('begin transaction read only'); row = (await c.query(sql.replace("(select system_identifier::text from pg_control_system())", 'null'))).rows[0]; }
      await c.query('rollback');
      await c.end();
      process.stdout.write(JSON.stringify(row ?? {}));
    })().catch((e) => { process.stdout.write(JSON.stringify({ unreachable: ['ECONNREFUSED', 'ENOTFOUND', 'EADDRNOTAVAIL'].includes(e && e.code) })); process.exit(3); });`;
  const loopback = urlIsLoopback(url);
  let server: ServerFacts = { port: null, dataDirectory: null, systemIdentifier: null, marker: null, loopback };
  if (loopback) {
    const { RENASKI_PROBE_URL: _drop, ...rest } = env;
    const res = spawnSync(process.execPath, ['-e', child], { env: { ...rest, RENASKI_PROBE_URL: url }, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS * 3 });
    if (res.status !== 0) {
      let unreachable = false;
      try {
        unreachable = (JSON.parse(res.stdout || '{}') as { unreachable?: boolean }).unreachable === true;
      } catch {
        unreachable = false;
      }
      return { ok: false, unreachable, problems: ['the database could not be reached to check what it is'] };
    }
    const row = JSON.parse(res.stdout || '{}') as Record<string, unknown>;
    server = {
      loopback,
      port: row.port == null ? null : Number(row.port),
      dataDirectory: typeof row.data_directory === 'string' && row.data_directory !== '' ? row.data_directory : null,
      systemIdentifier: typeof row.system_identifier === 'string' ? row.system_identifier : null,
      marker: typeof row.marker === 'string' ? row.marker : null,
    };
  }
  return identityVerdict({ mode, server, installs: installFacts(env), realpath: realpathOr });
}
