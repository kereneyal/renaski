import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapterSettings, PRISMA6_POOL } from './db-adapter';

const BASE = 'postgresql://u:p@127.0.0.1:5432/db';

test('a bare URL opens the pool Prisma 6 opened: 2 × CPUs + 1, 10 s wait, 300 s idle, public schema', () => {
  const { pool, schema } = adapterSettings(BASE, { cpus: 4 });
  assert.equal(schema, undefined);
  assert.equal(pool.max, 9);
  assert.equal(pool.connectionTimeoutMillis, Math.max(PRISMA6_POOL.poolTimeoutS, PRISMA6_POOL.connectTimeoutS) * 1000);
  assert.equal(pool.idleTimeoutMillis, PRISMA6_POOL.idleLifetimeS * 1000);
  assert.equal(pool.options, undefined);
  assert.equal(pool.maxLifetimeSeconds, undefined);
  assert.equal(pool.connectionString, BASE);
});

test("Prisma 6's URL parameters become pool settings and never reach pg", () => {
  const url = `${BASE}?schema=drill_1&connection_limit=3&pool_timeout=20&connect_timeout=7&max_idle_connection_lifetime=60&max_connection_lifetime=900&pgbouncer=true&statement_cache_size=0&socket_timeout=5&sslmode=disable`;
  const { pool, schema } = adapterSettings(url, { cpus: 4 });
  assert.equal(schema, 'drill_1');
  assert.equal(pool.max, 3);
  assert.equal(pool.connectionTimeoutMillis, 20_000);
  assert.equal(pool.idleTimeoutMillis, 60_000);
  assert.equal(pool.maxLifetimeSeconds, 900);
  assert.equal(pool.options, '-c search_path="drill_1"');
  const left = new URL(String(pool.connectionString)).searchParams;
  assert.deepEqual([...left.keys()], ['sslmode'], 'only what pg itself reads is left on the address');
});

test('a zero timeout means no limit, as it did for Prisma 6', () => {
  assert.equal(adapterSettings(`${BASE}?pool_timeout=0`).pool.connectionTimeoutMillis, 0);
  assert.equal(adapterSettings(`${BASE}?connect_timeout=0`).pool.connectionTimeoutMillis, 0);
});

test('a malformed parameter falls back to the default instead of breaking the pool', () => {
  const { pool } = adapterSettings(`${BASE}?connection_limit=-2&pool_timeout=abc&connect_timeout=`, { cpus: 1 });
  assert.equal(pool.max, 3);
  assert.equal(pool.connectionTimeoutMillis, 10_000);
});

test('the fetch lock: exactly one connection, never closed while idle', () => {
  const { pool } = adapterSettings(`${BASE}?connection_limit=12`, { connections: 1, keepIdle: true });
  assert.equal(pool.max, 1);
  assert.equal(pool.idleTimeoutMillis, 0);
});

test('a schema name is quoted for search_path: quotes doubled, spaces and backslashes escaped', () => {
  const { pool, schema } = adapterSettings(`${BASE}?schema=${encodeURIComponent('we"ird na\\me')}`);
  assert.equal(schema, 'we"ird na\\me');
  assert.equal(pool.options, '-c search_path="we""ird\\ na\\\\me"');
});

test('an empty schema parameter is the public schema', () => {
  const { pool, schema } = adapterSettings(`${BASE}?schema=`);
  assert.equal(schema, undefined);
  assert.equal(pool.options, undefined);
});
