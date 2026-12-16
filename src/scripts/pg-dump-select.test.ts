import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choosePgDump, formatPgVersion, parsePgVersion, pgDumpCandidates, pgDumpDecision, type PgDumpProbe } from './pg-dump-select';

const SERVER = { major: 16, minor: 16 };
const ok = (path: string, output: string): PgDumpProbe => ({ path, output });

test('parsePgVersion reads pg_dump, postgres and version() lines', () => {
  assert.deepEqual(parsePgVersion('pg_dump (PostgreSQL) 16.16\n'), { major: 16, minor: 16 });
  assert.deepEqual(parsePgVersion('postgres (PostgreSQL) 16.16'), { major: 16, minor: 16 });
  assert.deepEqual(parsePgVersion('pg_dump (PostgreSQL) 16.16 (Ubuntu 16.16-1.pgdg24.04+1)'), { major: 16, minor: 16 });
  assert.deepEqual(parsePgVersion('PostgreSQL 16.16 on aarch64-apple-darwin24.6.0, compiled by Apple clang'), { major: 16, minor: 16 });
  assert.deepEqual(parsePgVersion('pg_dump (PostgreSQL) 17.2'), { major: 17, minor: 2 });
});

test('parsePgVersion refuses what is not a major.minor PostgreSQL version', () => {
  for (const text of ['', 'pg_dump', 'pg_dump (PostgreSQL) 16', 'pg_dump (PostgreSQL) 16.', 'pg_dump (PostgreSQL) 16.16.1', 'pg_dump (PostgreSQL) 9.6.24', 'mysqldump  Ver 8.0', 'pg_dump (PostgreSQL) 16beta1', '16.16']) {
    assert.equal(parsePgVersion(text), null, text);
  }
});

test('an exact major.minor match is chosen', () => {
  const r = choosePgDump(SERVER, [ok('pg_dump', 'pg_dump (PostgreSQL) 16.16\n')]);
  assert.equal(r.kind, 'match');
  assert.equal(r.kind === 'match' && r.path, 'pg_dump');
  assert.deepEqual(r.rejected, []);
});

test('with several candidates the first exact one wins, and the others say why they were passed over', () => {
  const r = choosePgDump(SERVER, [
    ok('pg_dump', 'pg_dump (PostgreSQL) 16.15'),
    ok('/usr/lib/postgresql/17/bin/pg_dump', 'pg_dump (PostgreSQL) 17.6'),
    ok('/usr/lib/postgresql/16/bin/pg_dump', 'pg_dump (PostgreSQL) 16.16'),
    ok('/opt/homebrew/opt/postgresql@16/bin/pg_dump', 'pg_dump (PostgreSQL) 16.16'),
  ]);
  assert.equal(r.kind, 'match');
  assert.equal(r.kind === 'match' && r.path, '/usr/lib/postgresql/16/bin/pg_dump');
  assert.deepEqual(r.rejected, ['pg_dump: 16.15, not 16.16', '/usr/lib/postgresql/17/bin/pg_dump: 17.6, not 16.16']);
});

test('a minor mismatch is no match, older or newer (16.14, 16.15 and 16.17 against 16.16)', () => {
  for (const minor of [14, 15, 17]) {
    const r = choosePgDump(SERVER, [ok('pg_dump', `pg_dump (PostgreSQL) 16.${minor}`)]);
    assert.equal(r.kind, 'none', String(minor));
    assert.deepEqual(r.rejected, [`pg_dump: 16.${minor}, not 16.16`]);
  }
  assert.equal(choosePgDump(SERVER, [ok('pg_dump', 'pg_dump (PostgreSQL) 17.16')]).kind, 'none');
});

test('a malformed version is passed over, with what it printed', () => {
  const r = choosePgDump(SERVER, [ok('pg_dump', 'something else entirely')]);
  assert.equal(r.kind, 'none');
  assert.deepEqual(r.rejected, ['pg_dump: no version in "something else entirely"']);
});

test('a command that fails, or a tool that is missing, is passed over with its reason', () => {
  const r = choosePgDump(SERVER, [
    { path: 'pg_dump', output: null, error: 'ENOENT' },
    { path: '/usr/lib/postgresql/16/bin/pg_dump', output: null, error: 'EACCES' },
    { path: '/usr/local/opt/postgresql@16/bin/pg_dump', output: null },
  ]);
  assert.equal(r.kind, 'none');
  assert.deepEqual(r.rejected, ['pg_dump: not run (ENOENT)', '/usr/lib/postgresql/16/bin/pg_dump: not run (EACCES)', '/usr/local/opt/postgresql@16/bin/pg_dump: not run (failed)']);
});

test('pgDumpCandidates: the PATH first, then every version folder of the usual install roots', () => {
  const dirs: Record<string, string[]> = { '/usr/lib/postgresql': ['16', '17'], '/opt/homebrew/opt': ['postgresql@16'] };
  assert.deepEqual(pgDumpCandidates((d) => dirs[d] ?? null), [
    'pg_dump',
    '/usr/lib/postgresql/16/bin/pg_dump',
    '/usr/lib/postgresql/17/bin/pg_dump',
    '/opt/homebrew/opt/postgresql@16/bin/pg_dump',
  ]);
  assert.deepEqual(pgDumpCandidates(() => null), ['pg_dump']);
});

test('required mode: an exact match runs, anything else stops before a comparison', () => {
  const match = choosePgDump(SERVER, [ok('/usr/lib/postgresql/16/bin/pg_dump', 'pg_dump (PostgreSQL) 16.16')]);
  assert.deepEqual(pgDumpDecision(SERVER, match, true), { ok: true, pgDump: '/usr/lib/postgresql/16/bin/pg_dump', line: 'pg_dump: /usr/lib/postgresql/16/bin/pg_dump (16.16) for server 16.16' });

  const stale = pgDumpDecision(SERVER, choosePgDump(SERVER, [ok('pg_dump', 'pg_dump (PostgreSQL) 16.15')]), true);
  assert.equal(stale.ok, false);
  assert.equal(stale.pgDump, null);
  assert.equal(stale.line, 'pg_dump 16.16 is required (DRILL_REQUIRE_PG_DUMP=1) and was not found (passed over: pg_dump: 16.15, not 16.16)');

  const missing = pgDumpDecision(SERVER, choosePgDump(SERVER, []), true);
  assert.equal(missing.ok, false);
  assert.equal(missing.line, 'pg_dump 16.16 is required (DRILL_REQUIRE_PG_DUMP=1) and was not found');

  assert.equal(pgDumpDecision(null, null, true).ok, false);
});

test('optional mode: no exact match falls back to the catalog fingerprint, and says so', () => {
  const stale = pgDumpDecision(SERVER, choosePgDump(SERVER, [ok('pg_dump', 'pg_dump (PostgreSQL) 16.14')]), false);
  assert.deepEqual(stale, { ok: true, pgDump: null, line: 'pg_dump: none matches server 16.16 (passed over: pg_dump: 16.14, not 16.16) — the schema is compared by catalog fingerprint only' });
  const unknown = pgDumpDecision(null, null, false);
  assert.equal(unknown.ok, true);
  assert.equal(unknown.pgDump, null);
  assert.match(unknown.line, /server version could not be read .*catalog fingerprint only/);
});

test('the decision line names versions and paths, never a connection string', () => {
  const lines = [
    pgDumpDecision(SERVER, choosePgDump(SERVER, [ok('pg_dump', 'pg_dump (PostgreSQL) 16.16')]), true).line,
    pgDumpDecision(SERVER, choosePgDump(SERVER, [ok('pg_dump', 'pg_dump (PostgreSQL) 16.15')]), true).line,
  ];
  for (const line of lines) assert.doesNotMatch(line, /postgres(ql)?:\/\/|password|@127\./);
  assert.equal(formatPgVersion(SERVER), '16.16');
});
