import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { Client } from 'pg';
import { destinationProblems, disposableMarker, isDisposableToken, DISPOSABLE_MARKER_PREFIX } from './identity';
import { installFacts, probeServer } from './probe';

/*
 * Making, adopting and dropping disposable databases (ADR 1077). Every step
 * asks the server where it is first and refuses an install's server; a
 * database is marked disposable only when this code created it, or found it
 * with no table of its own (a fresh CI service database). Dropping needs the
 * marker with this run's token. Test and drill tooling only.
 */

// "test" in the name too: smoke-guard.ts's name rule still applies, before the server is asked anything.
const NAME_PREFIX = 'test_renaski_disposable_';

class DisposableDatabaseError extends Error {
  constructor(message: string) {
    super(`disposable database: ${message}`);
    this.name = 'DisposableDatabaseError';
  }
}

function realpathOr(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

export function newDisposableToken(): string {
  return randomBytes(24).toString('base64url');
}

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteLiteral = (text: string) => `'${text.replace(/'/g, "''")}'`;

async function assertNotAnInstall(url: string): Promise<void> {
  const server = await probeServer(url);
  const problems = destinationProblems(server, installFacts(), realpathOr);
  if (problems.length > 0) throw new DisposableDatabaseError(`refused: ${problems.join('; ')}`);
}

async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** A new, empty database on the server `serverUrl` reaches, marked with `token`. Returns its URL. */
export async function createDisposable(serverUrl: string, token: string): Promise<{ url: string; name: string }> {
  if (!isDisposableToken(token)) throw new DisposableDatabaseError('the token is not a disposable token');
  await assertNotAnInstall(serverUrl);
  const name = `${NAME_PREFIX}${randomBytes(6).toString('hex')}`;
  await withClient(serverUrl, async (c) => {
    await c.query(`create database ${quoteIdent(name)}`);
    await c.query(`comment on database ${quoteIdent(name)} is ${quoteLiteral(disposableMarker(token))}`);
  });
  return { url: withDatabase(serverUrl, name), name };
}

/**
 * An empty database with no marker, on the throwaway server `serve` started (CI's
 * stand-in for a service container): `adopt` marks it, exactly as it marked the
 * container's. The server is asked where it is first, so an install's is refused.
 */
export async function createEmptyDatabase(serverUrl: string, name: string): Promise<void> {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new DisposableDatabaseError(`refused: ${JSON.stringify(name)} is not a plain database name`);
  await assertNotAnInstall(serverUrl);
  await withClient(serverUrl, (c) => c.query(`create database ${quoteIdent(name)}`));
}

/**
 * Marks a database that already exists, but only when it holds no table of
 * its own and no marker of another run: what a CI service container creates.
 * A database with even one table (an install's always has dozens) is refused.
 */
export async function adoptDisposable(url: string, token: string): Promise<void> {
  if (!isDisposableToken(token)) throw new DisposableDatabaseError('the token is not a disposable token');
  await assertNotAnInstall(url);
  await withClient(url, async (c) => {
    const tables = (await c.query(`select count(*)::int n from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r','p','v','m','f') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'`)).rows[0].n as number;
    if (tables > 0) throw new DisposableDatabaseError(`refused: the database already holds ${tables} tables; only an empty database is adopted`);
    const name = (await c.query('select current_database() as name')).rows[0].name as string;
    const marker = (await c.query(`select shobj_description((select oid from pg_database where datname = current_database()), 'pg_database') as m`)).rows[0].m as string | null;
    if (marker && marker.startsWith(DISPOSABLE_MARKER_PREFIX) && marker !== disposableMarker(token)) throw new DisposableDatabaseError('refused: the database belongs to another run');
    await c.query(`comment on database ${quoteIdent(name)} is ${quoteLiteral(disposableMarker(token))}`);
  });
}

/** Drops a database only when it carries this run's marker, from a connection to the server's maintenance database. */
export async function dropDisposable(url: string, token: string): Promise<void> {
  const server = await probeServer(url);
  if (server.marker !== disposableMarker(token)) throw new DisposableDatabaseError('refused: the database does not carry this run\'s marker');
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  await withClient(withDatabase(url, 'postgres'), (c) => c.query(`drop database if exists ${quoteIdent(name)} with (force)`));
}
