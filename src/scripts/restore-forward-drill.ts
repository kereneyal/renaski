// ADR 1070: refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names, before anything opens it.
import './drill-guard';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config';
import { newPrismaClient } from '../db-client';
import { APP_ROOT } from '../app-root';
import { applyServerSchema } from '../migrate-start';
import { dataDirFor } from '../local/data-dir';
import { dumpDatabase } from '../backup/database';
import { keyFromRecoveryCode, newBackupKey, recoveryCode, sealBackup, summarize, type DumpedTable } from '../backup/format';
import { readCarried, stageRestore, type StageResult } from '../backup/restore-stage';
import { keepRestored, stageUndo, swapPending } from '../backup/restore-swap';
import { clearPending, readPending, readResult } from '../backup/restore-files';

/*
 * `npm run drill:restore-forward` (ADR 1082), on a throwaway cluster only:
 *
 *   npm run build && npm run test:disposable -- run --migrate -- node dist/scripts/restore-forward-drill.js
 *
 * Every restore path against a real PostgreSQL, with the app's own migration
 * runner: a backup as this version writes it (its history in the header)
 * restored at the same point; a 2.63.12 and a 2.64.x database, each built from
 * its own migrations, backed up as that version wrote it (no history in the
 * header) and brought forward; every refusal; a stage stopped after each step; too
 * little disk; the swap failed and killed between its two renames, another
 * connection open, a swap that committed before its files were written; and
 * the undo. After each failure the live data must read back exactly as before
 * and no scratch schema may be left.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);
const MIGRATIONS = path.join(APP_ROOT, 'prisma', 'migrations');
const POINT_2_63_12 = '20261203150000_assisted_apply_foundation';
/** The newest migration 2.64.0 and 2.64.1 carried (released-histories.json). */
const POINT_2_64 = '20261225220000_auto_scoring';
const DATA_DIR = dataDirFor(process.platform, process.env, os.homedir());

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  u.searchParams.delete('schema');
  return u.toString();
}

async function sql<T = Record<string, unknown>>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const u = new URL(url);
  u.searchParams.delete('schema');
  const c = newPrismaClient(u.toString(), { connections: 1 });
  try {
    return /^\s*(select|with)\b/i.test(text) ? await c.$queryRawUnsafe<T[]>(text, ...params) : ((await c.$executeRawUnsafe(text, ...params)), []);
  } finally {
    await c.$disconnect();
  }
}

/** A value of the column's type, for a NOT NULL column with no default. */
function valueFor(type: string, udt: string, enums: Map<string, string>, id: number): string {
  if (enums.has(udt)) return `'${enums.get(udt)}'`;
  if (type === 'ARRAY') return `'{}'`;
  if (/char|text/.test(type)) return `'drill-${id}'`;
  if (/int|numeric|double|real/.test(type)) return '1';
  if (type === 'boolean') return 'false';
  if (/timestamp|date/.test(type)) return 'now()';
  if (/json/.test(type)) return `'{}'`;
  throw new Error(`no drill value for ${type}`);
}

/** One row in each of these tables, with only the columns that must be given, in the schema as it stands. */
async function seedRows(url: string, tables: string[], id: number): Promise<void> {
  const enums = new Map(
    (await sql<{ t: string; l: string }>(url, `SELECT t.typname AS t, min(e.enumlabel) AS l FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid GROUP BY t.typname`)).map((r) => [r.t, r.l]),
  );
  for (const table of tables) {
    const cols = await sql<{ c: string; type: string; udt: string }>(
      url,
      `SELECT column_name AS c, data_type AS type, udt_name AS udt FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL`,
      [table],
    );
    const names = ['id', ...cols.map((c) => c.c).filter((c) => c !== 'id')];
    const values = [String(id), ...cols.filter((c) => c.c !== 'id').map((c) => (c.c === 'companyId' ? String(id) : valueFor(c.type, c.udt, enums, id)))];
    await sql(url, `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${values.join(', ')})`);
  }
}

async function liveFingerprint(url: string): Promise<string> {
  const db = newPrismaClient(url);
  try {
    return JSON.stringify(summarize((await dumpDatabase(db)).tables));
  } finally {
    await db.$disconnect();
  }
}

async function restoreSchemas(url: string): Promise<string[]> {
  return (await sql<{ n: string }>(url, `SELECT nspname AS n FROM pg_namespace WHERE nspname LIKE 'renaski\\_restore\\_%' ORDER BY 1`)).map((r) => r.n);
}

async function allRestoreSchemas(url: string): Promise<string[]> {
  return (await sql<{ n: string }>(url, `SELECT nspname AS n FROM pg_namespace WHERE nspname LIKE 'renaski\\_%' ORDER BY 1`)).map((r) => r.n);
}

function freeDisk(): number {
  const s = fs.statfsSync(DATA_DIR);
  return Number(s.bavail) * Number(s.bsize);
}

async function stage(file: Buffer, key: Buffer, extra: { failAfter?: 'rebuild' | 'rows' | 'forward'; freeBytes?: () => number | null; migrationsDir?: string; maxTextBytes?: number } = {}): Promise<StageResult> {
  return stageRestore(file, key, { maxTextBytes: extra.maxTextBytes, databaseUrl: config.DATABASE_URL, migrationsDir: extra.migrationsDir ?? MIGRATIONS, dataDir: DATA_DIR, freeBytes: extra.freeBytes ?? freeDisk, failAfter: extra.failAfter });
}

async function expectUntouched(what: string, before: string): Promise<void> {
  assert.equal(await liveFingerprint(config.DATABASE_URL), before, `${what}: the live data changed`);
  assert.deepEqual(await restoreSchemas(config.DATABASE_URL), [], `${what}: a scratch schema was left`);
  assert.equal(readPending(DATA_DIR), null, `${what}: a restore was left waiting`);
}

const asDump = (tables: DumpedTable[]) => tables;

async function main(): Promise<void> {
  const live = config.DATABASE_URL;
  const carried = readCarried(MIGRATIONS);
  fs.mkdirSync(DATA_DIR, { recursive: true });

  // ---- The live database, at this version, with rows of its own.
  await seedRows(live, ['company', 'job'], 1);
  const key = newBackupKey();
  const code = recoveryCode(key);

  // ---- 1. A backup as this version writes it: its history in the header, at this version's newest migration.
  // (A backup as 2.64.x wrote it, with no history, is part 2: this database is past 2.64.x's point.)
  const liveDb = newPrismaClient(live);
  const dump = await dumpDatabase(liveDb);
  await liveDb.$disconnect();
  const asOld = sealBackup(dump.tables, { schema: dump.schema, migrations: carried, createdAt: new Date() }, key);
  await seedRows(live, ['company'], 2); // a change after the backup: it must survive in the kept schema
  const beforeSame = await liveFingerprint(live);

  // Refusals first, each leaving everything as it was.
  const wrongKey = await stage(asOld, newBackupKey());
  assert.equal(!wrongKey.ok && wrongKey.failure.code, 'key');
  await expectUntouched('a wrong key', beforeSame);
  const damaged = Buffer.from(asOld);
  damaged[damaged.length - 30] = damaged[damaged.length - 30]! ^ 0xff;
  const bad = await stage(damaged, key);
  assert.equal(!bad.ok && bad.failure.code, 'damaged');
  await expectUntouched('a damaged file', beforeSame);
  for (const [schema, wanted] of [
    ['29991231000000_from_the_future', 'newer'],
    ['20261201999999_not_a_migration', 'unknown-migration'],
  ] as const) {
    const r = await stage(sealBackup(dump.tables, { schema, createdAt: new Date() }, key), key);
    assert.equal(!r.ok && r.failure.code === 'refused' && r.failure.refusal.code, wanted, schema);
    await expectUntouched(wanted, beforeSame);
  }
  const forged = carried.map((m, i) => (i === 3 ? { ...m, checksum: '0'.repeat(64) } : m));
  const checksum = await stage(sealBackup(dump.tables, { schema: dump.schema, migrations: forged, createdAt: new Date() }, key), key);
  assert.equal(!checksum.ok && checksum.failure.code === 'refused' && checksum.failure.refusal.code, 'checksum');
  await expectUntouched('a changed checksum', beforeSame);
  const extraColumn = dump.tables.map((t) => (t.name === 'job' ? { ...t, rows: t.rows.map((r) => ({ ...(r as object), notAColumn: 1 })) } : t));
  const structure = await stage(sealBackup(asDump(extraColumn), { schema: dump.schema, migrations: carried, createdAt: new Date() }, key), key);
  assert.equal(!structure.ok && structure.failure.code, 'structure');
  await expectUntouched('columns that differ', beforeSame);
  const tooBig = await stage(asOld, key, { maxTextBytes: 1024 });
  assert.equal(!tooBig.ok && tooBig.failure.code, 'too-large');
  await expectUntouched('rows that unpack past the limit', beforeSame);
  const tooFull = await stage(asOld, key, { freeBytes: () => 10 });
  assert.equal(!tooFull.ok && tooFull.failure.code, 'disk');
  await expectUntouched('too little disk', beforeSame);
  for (const step of ['rebuild', 'rows'] as const) {
    const stopped = await stage(asOld, key, { failAfter: step });
    assert.equal(!stopped.ok && stopped.failure.code, 'failed', step);
    await expectUntouched(`a stage stopped after ${step}`, beforeSame);
  }
  say('✓ refused without a change: wrong key, damaged file, newer, unknown migration, changed checksum, other columns, unpacks too large, too little disk, stopped after each step');

  // The recovery code alone opens it, as on another computer.
  const same = await stage(asOld, keyFromRecoveryCode(code));
  assert.ok(same.ok, JSON.stringify(!same.ok && same.failure));
  assert.equal(same.route.evidence, 'listed');
  assert.equal(same.route.kind, carried.at(-1)!.name === dump.schema ? 'same' : 'forward');
  assert.equal(await liveFingerprint(live), beforeSame, 'staging changed the live data');
  for (const f of ['pending.json']) {
    const text = fs.readFileSync(path.join(DATA_DIR, 'restore', f), 'utf8');
    assert.ok(!text.includes(code) && !text.includes(key.toString('base64')) && !text.includes('drill'), `${f} holds a key, the code or a row`);
  }
  say(`✓ this version's backup staged (${same.route.kind}, evidence ${same.route.evidence}); restored schema ${same.measures.restoredBytes} bytes, live ${same.measures.liveBytes} bytes`);

  // The swap: failed between its renames, then killed between them, then with another connection open.
  await assert.rejects(swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null, between: async () => { throw new Error('fail between the renames (drill)'); } }));
  assert.equal(await liveFingerprint(live), beforeSame, 'a failed swap changed the live data');
  assert.ok(readPending(DATA_DIR), 'a failed swap lost the waiting restore');
  await assert.rejects(
    swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null, between: async (pid) => { await sql(live, 'SELECT pg_terminate_backend($1)', [pid]); } }),
  );
  assert.equal(await liveFingerprint(live), beforeSame, 'a killed swap changed the live data');
  assert.ok((await restoreSchemas(live)).includes(same.pending.incoming), 'a killed swap lost the restored schema');
  const other = newPrismaClient(withDatabase(live, new URL(live).pathname.slice(1)), { connections: 1, keepIdle: true });
  await other.$queryRawUnsafe('SELECT 1');
  const busy = await swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null });
  await other.$disconnect();
  assert.equal(busy.kind, 'busy');
  assert.equal(await liveFingerprint(live), beforeSame, 'a busy swap changed the live data');
  say('✓ the swap is all or nothing: failed and killed between its two renames, refused with another connection open');

  const swapped = await swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null });
  assert.equal(swapped.kind, 'swapped');
  const restored = JSON.parse(await liveFingerprint(live)) as { name: string; rows: number; hash: string }[];
  const wantedJob = summarize(dump.tables).find((t) => t.name === 'job')!;
  assert.equal(restored.find((t) => t.name === 'company')!.rows, 1, 'the company added after the backup is still live');
  assert.equal(restored.find((t) => t.name === 'job')!.hash, wantedJob.hash);
  const result = readResult(DATA_DIR)!;
  const kept = await sql<{ n: string }>(live, `SELECT count(*)::text AS n FROM "${result.keptAs}".company`);
  assert.equal(kept[0]!.n, '2', 'the data from before the restore is not kept');
  say('✓ swapped: the backup is live, the data from before is kept whole under its own name');

  // Undo, as the page writes it: the kept schema comes back, the restored one is kept in turn.
  assert.ok(stageUndo(DATA_DIR, carried.at(-1)!.name, new Date(Date.now() + 1000)));
  const undone = await swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null });
  assert.equal(undone.kind, 'swapped');
  assert.equal(await liveFingerprint(live), beforeSame, 'the undo did not bring the data back exactly');
  say('✓ undone: the data from before the restore is back, exactly');
  assert.equal(await keepRestored(live, DATA_DIR), true);
  assert.equal(readResult(DATA_DIR), null);
  assert.deepEqual(await allRestoreSchemas(live), [], 'keeping left a schema behind');

  // A swap that committed but whose start stopped before the files: the next start only finishes it.
  const again = await stage(asOld, key);
  assert.ok(again.ok);
  const direct = newPrismaClient(live, { connections: 1 });
  await direct.$transaction([direct.$executeRawUnsafe(`ALTER SCHEMA public RENAME TO "${again.pending.outgoingAs}"`), direct.$executeRawUnsafe(`ALTER SCHEMA "${again.pending.incoming}" RENAME TO public`)]);
  await direct.$disconnect();
  assert.equal((await swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null })).kind, 'finished');
  assert.equal(readPending(DATA_DIR), null);
  assert.equal(await keepRestored(live, DATA_DIR), true);
  assert.deepEqual(await allRestoreSchemas(live), [], 'keeping left a schema behind');
  say('✓ a swap that committed before its files were written is finished, not repeated');

  // ---- 2. An older version's database, built from its own migrations, backed up as it wrote it and brought forward.
  await bringForward(live, key, carried, POINT_2_63_12, ['2.63.12'], 7, true);
  await bringForward(live, key, carried, POINT_2_64, ['2.64.0', '2.64.1'], 8, false);

  clearPending(DATA_DIR);
  say('restore-forward drill: all checks passed');
}

async function bringForward(
  live: string,
  key: Buffer,
  carried: ReturnType<typeof readCarried>,
  point: string,
  releases: string[],
  id: number,
  withFailures: boolean,
): Promise<void> {
  const oldName = `drill_old_${point.slice(0, 8)}`;
  await sql(live, `DROP DATABASE IF EXISTS ${oldName}`);
  await sql(live, `CREATE DATABASE ${oldName}`);
  const oldUrl = withDatabase(live, oldName);
  const base = fs.mkdtempSync(path.join(DATA_DIR, 'base-'));
  fs.copyFileSync(path.join(MIGRATIONS, 'migration_lock.toml'), path.join(base, 'migration_lock.toml'));
  for (const m of carried.filter((m) => m.name <= point)) {
    fs.mkdirSync(path.join(base, m.name));
    fs.copyFileSync(path.join(MIGRATIONS, m.name, 'migration.sql'), path.join(base, m.name, 'migration.sql'));
  }
  await applyServerSchema({ databaseUrl: oldUrl, migrationsDir: base });
  fs.rmSync(base, { recursive: true, force: true });
  await seedRows(oldUrl, ['company', 'job'], id);
  const oldDb = newPrismaClient(oldUrl);
  const oldDump = await dumpDatabase(oldDb);
  await oldDb.$disconnect();
  assert.equal(oldDump.schema, point);
  const oldFile = sealBackup(oldDump.tables, { schema: oldDump.schema, createdAt: new Date() }, key);
  await sql(live, `DROP DATABASE ${oldName}`);

  const beforeForward = await liveFingerprint(live);
  if (withFailures) {
    const stoppedForward = await stage(oldFile, key, { failAfter: 'forward' });
    assert.equal(!stoppedForward.ok && stoppedForward.failure.code, 'failed');
    await expectUntouched('a stage stopped after the forward migrations', beforeForward);
    // A forward migration that breaks halfway (a bug in this version): the runner stops, the scratch schema goes.
    const brokenDir = fs.mkdtempSync(path.join(DATA_DIR, 'broken-'));
    fs.cpSync(MIGRATIONS, brokenDir, { recursive: true });
    const lastForward = carried.at(-1)!.name;
    fs.appendFileSync(path.join(brokenDir, lastForward, 'migration.sql'), '\nSELECT * FROM no_such_table_broken_on_purpose;\n');
    const broken = await stage(oldFile, key, { migrationsDir: brokenDir });
    fs.rmSync(brokenDir, { recursive: true, force: true });
    assert.equal(!broken.ok && broken.failure.code === 'failed' && broken.failure.step, 'forward', JSON.stringify(broken));
    await expectUntouched('a forward migration that fails', beforeForward);
    say('✓ a forward migration that fails halfway: nothing staged, live data as it was');
  }

  const forward = await stage(oldFile, key);
  assert.ok(forward.ok, JSON.stringify(!forward.ok && forward.failure));
  assert.equal(forward.route.kind, 'forward');
  assert.deepEqual(forward.route.releases, releases);
  assert.equal((await swapPending({ databaseUrl: live, dataDir: DATA_DIR, safetyCopy: null })).kind, 'swapped');
  const [job] = await sql<{ id: number; noResponseMuted: boolean }>(live, `SELECT id, "noResponseMuted" FROM job`);
  assert.equal(job?.id, id);
  assert.equal(job?.noResponseMuted, false, 'a column a later migration added has its default');
  const [top] = await sql<{ name: string }>(live, `SELECT migration_name AS name FROM _prisma_migrations ORDER BY migration_name DESC LIMIT 1`);
  assert.equal(top?.name, carried.at(-1)!.name);
  assert.equal(await keepRestored(live, DATA_DIR), true);
  assert.deepEqual(await allRestoreSchemas(live), [], 'keeping left a schema behind');
  say(`✓ a ${releases.join(' / ')} backup (no history in its header) brought forward through ${forward.route.forward.length} migrations and swapped in; this version's columns have their defaults`);
}

main().catch((err) => {
  process.stderr.write(`restore-forward drill FAILED: ${(err as Error).stack ?? String(err)}\n`);
  process.exitCode = 1;
});
