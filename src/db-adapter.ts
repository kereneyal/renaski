import { availableParallelism } from 'node:os';
import type { PoolConfig } from 'pg';

/*
 * How a database URL becomes the `pg` pool behind Prisma 7's driver adapter
 * (ADR 1071). Pure.
 *
 * Prisma 6 read its own parameters off the URL (quaint): `schema`,
 * `connection_limit`, `pool_timeout`, `connect_timeout`. `pg` reads none of
 * them, and its defaults are not Prisma 6's — no timeout at all, ten
 * connections, idle ones closed after ten seconds. So the parameters are read
 * here, taken off the address `pg` sees, and turned into the pool settings
 * Prisma 6 had: a URL that worked yesterday opens the same pool today.
 */

/** Prisma 6's pool defaults (quaint), kept as the defaults here. */
export const PRISMA6_POOL = {
  /** `pool_timeout`: how long a query waits for a free connection, in seconds. */
  poolTimeoutS: 10,
  /** `connect_timeout`: how long opening a connection may take, in seconds. */
  connectTimeoutS: 5,
  /** `max_idle_connection_lifetime`: an idle connection is closed after this, in seconds. */
  idleLifetimeS: 300,
} as const;

/** The URL parameters Prisma 6 read itself; `pg` must not see them. */
const PRISMA_PARAMS = [
  'schema',
  'connection_limit',
  'pool_timeout',
  'connect_timeout',
  'socket_timeout',
  'max_connection_lifetime',
  'max_idle_connection_lifetime',
  'pgbouncer',
  'statement_cache_size',
] as const;

export interface AdapterSettings {
  /** What `new PrismaPg(pool, options)` is given. */
  pool: PoolConfig;
  /** The schema Prisma's own queries name, or undefined for `public`. */
  schema: string | undefined;
}

export interface AdapterChoices {
  /** Exactly this many connections, whatever the URL says — the fetch lock's one. */
  connections?: number;
  /** Keep an idle connection open for ever: a session lock lives on it. */
  keepIdle?: boolean;
  /** Logical CPUs, for Prisma 6's default pool size (2 × CPUs + 1). */
  cpus?: number;
}

function seconds(value: string | null, fallback: number): number {
  if (value === null || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function count(value: string | null, fallback: number): number {
  if (value === null || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** The `pg` pool and the schema for one database URL, the way Prisma 6 would have opened it. */
export function adapterSettings(databaseUrl: string, choices: AdapterChoices = {}): AdapterSettings {
  const url = new URL(databaseUrl);
  const params = url.searchParams;
  const schemaParam = params.get('schema');
  const schema = schemaParam && schemaParam.length > 0 ? schemaParam : undefined;
  const cpus = choices.cpus ?? availableParallelism();
  const max = choices.connections ?? count(params.get('connection_limit'), cpus * 2 + 1);
  // Prisma 6 had two clocks — waiting for a free connection (10 s) and opening
  // one (5 s). `pg` has one for both, so it gets the longer of the two: a query
  // never gives up sooner than it did under Prisma 6.
  const poolTimeoutS = seconds(params.get('pool_timeout'), PRISMA6_POOL.poolTimeoutS);
  const connectTimeoutS = seconds(params.get('connect_timeout'), PRISMA6_POOL.connectTimeoutS);
  // 0 means "no limit" to both Prisma 6 and pg.
  const waitS = poolTimeoutS === 0 || connectTimeoutS === 0 ? 0 : Math.max(poolTimeoutS, connectTimeoutS);
  const idleS = choices.keepIdle ? 0 : seconds(params.get('max_idle_connection_lifetime'), PRISMA6_POOL.idleLifetimeS);
  const lifetimeS = seconds(params.get('max_connection_lifetime'), 0);
  for (const name of PRISMA_PARAMS) params.delete(name);

  const pool: PoolConfig = {
    connectionString: url.toString(),
    max,
    connectionTimeoutMillis: waitS * 1000,
    idleTimeoutMillis: idleS * 1000,
  };
  if (lifetimeS > 0) pool.maxLifetimeSeconds = lifetimeS;
  // Prisma 6 set the session's search_path to the URL's schema, so a raw query
  // with an unqualified table reached the same schema as the models did.
  if (schema) pool.options = `-c search_path=${quoteIdentifier(schema)}`;
  return { pool, schema };
}

/** A Postgres identifier in double quotes, safe inside `-c search_path=…`. */
function quoteIdentifier(name: string): string {
  // `options` is split on spaces by libpq-style parsing in the server; a
  // backslash escapes one. A double quote inside is doubled.
  return `"${name.replace(/"/g, '""')}"`.replace(/\\/g, '\\\\').replace(/ /g, '\\ ');
}
