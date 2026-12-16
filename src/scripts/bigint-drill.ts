// ADR 1005 addendum: `npm run drill:bigint` — the exact-integer backup, proven on a real PostgreSQL.
// It refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names (drill-guard).
import './drill-guard';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { newPrismaClient } from '../db-client';
import type { PrismaClient } from '../generated/prisma/client';
import { config } from '../config';
import { PRISMA_CLI_ENV } from '../prisma-env';
import { dumpDatabase, restoreDatabase } from '../backup/database';
import { keyFromRecoveryCode, newBackupKey, openBackup, recoveryCode, sealBackup, summarize, tableHash, keyId, BackupFormatError } from '../backup/format';

/*
 * What this proves, on a throwaway database, with the real dump and restore:
 *  - every bigint from −2^63 to 2^63 − 1 at the edges (and null) reads back exactly;
 *  - the backup, the restored database and a second backup agree table by table;
 *  - a tampered file and a wrong key are refused;
 *  - a restore that does not read back as backed up rolls back, leaving the target as it was;
 *  - a file written by the previous reader is restored when its integers are safe, and refused when rounded.
 * The scratch databases are dropped at the end, whatever happened.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);

const EDGE_VALUES = [
  '0', '1', '-1',
  '9007199254740991', '-9007199254740991',   // 2^53 − 1
  '9007199254740992', '-9007199254740992',   // 2^53
  '9007199254740993', '-9007199254740993',   // 2^53 + 1
  '9223372036854775807', '-9223372036854775808', // 2^63 − 1 and −2^63
  '1234567890123456789',
];

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function createProbe(db: PrismaClient): Promise<void> {
  await db.$executeRawUnsafe(`CREATE TABLE bigint_probe (id bigint PRIMARY KEY, simhash bigint, note text)`);
  for (const [i, v] of EDGE_VALUES.entries()) {
    await db.$executeRawUnsafe(`INSERT INTO bigint_probe (id, simhash, note) VALUES ($1::bigint, $2::bigint, $3)`, v, i % 2 === 0 ? null : v, `row ${i}`);
  }
  await db.$executeRawUnsafe(`INSERT INTO bigint_probe (id, simhash, note) VALUES (9007199254740994, NULL, 'null simhash')`);
}

async function readExact(db: PrismaClient): Promise<unknown[]> {
  return db.$queryRawUnsafe(`SELECT id::text AS id, simhash::text AS simhash, note FROM bigint_probe ORDER BY id`);
}

/** The previous reader and writer, reproduced: JSON numbers from json_agg, version 1 layout. */
function legacyFile(tables: { name: string; rows: unknown[] }[], schema: string, key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const header = {
    v: 1, createdAt: new Date().toISOString(), schema, keyId: keyId(key), nonce: nonce.toString('base64'),
    tables: tables.map((t) => ({ name: t.name, rows: t.rows.length, hash: tableHash(t.rows) })),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(headerBytes.length);
  const body = gzipSync(Buffer.from(tables.map((t) => JSON.stringify(t)).join('\n'), 'utf8'));
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(headerBytes);
  const sealed = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([Buffer.from('JCBK1\n', 'utf8'), length, headerBytes, sealed, cipher.getAuthTag()]);
}

async function main(): Promise<void> {
  const admin = newPrismaClient(withDatabase(config.DATABASE_URL, 'postgres'));
  const tag = randomBytes(4).toString('hex');
  const sourceName = `bigint_src_${tag}`;
  const targetName = `bigint_dst_${tag}`;
  const made: string[] = [];
  let source: PrismaClient | null = null;
  let target: PrismaClient | null = null;
  try {
    for (const name of [sourceName, targetName]) {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
      made.push(name);
      execSync('npx prisma migrate deploy', { env: { ...process.env, ...PRISMA_CLI_ENV, DATABASE_URL: withDatabase(config.DATABASE_URL, name) }, stdio: 'ignore' });
    }
    source = newPrismaClient(withDatabase(config.DATABASE_URL, sourceName));
    target = newPrismaClient(withDatabase(config.DATABASE_URL, targetName));
    await createProbe(source);
    await createProbe(target);
    await target.$executeRawUnsafe('DELETE FROM bigint_probe');
    const before = await readExact(source);
    assert.equal(before.length, EDGE_VALUES.length + 1);
    say(`✓ probe table: ${before.length} rows with bigint edges, from -2^63 to 2^63 - 1, and null`);

    const dump = await dumpDatabase(source);
    const key = newBackupKey();
    const file = sealBackup(dump.tables, { schema: dump.schema, createdAt: new Date() }, key);
    const opened = openBackup(file, keyFromRecoveryCode(recoveryCode(key)));
    assert.equal(opened.header.v, 2, 'the new writer uses format 2');
    say('✓ backup sealed in format 2, opened with the recovery code');

    await restoreDatabase(target, { schema: opened.header.schema, tables: opened.tables, summary: opened.header.tables });
    assert.deepEqual(await readExact(target), before, 'every bigint reads back exactly after the restore');
    say('✓ restored: every bigint equal to the source, digit for digit (read as text)');

    const again = await dumpDatabase(target);
    assert.deepEqual(summarize(again.tables), summarize(dump.tables), 'a backup of the restore has the same fingerprints');
    say('✓ a second backup of the restored database matches the first, table by table');

    const tampered = Buffer.from(file);
    tampered[tampered.length - 40] = tampered[tampered.length - 40]! ^ 0xff;
    assert.throws(() => openBackup(tampered, key), BackupFormatError);
    assert.throws(() => openBackup(file, newBackupKey()), /another key/);
    say('✓ a corrupted file and a wrong key are refused');

    // Rollback: a backup whose fingerprint for the probe table is wrong must not leave the target changed.
    const wrong = opened.header.tables.map((t) => (t.name === 'bigint_probe' ? { ...t, hash: '0'.repeat(64) } : t));
    await assert.rejects(restoreDatabase(target, { schema: opened.header.schema, tables: opened.tables, summary: wrong }), /did not read back/);
    assert.deepEqual(await readExact(target), before, 'a failed restore rolled back: the target still holds the rows it had');
    say('✓ a restore that does not read back is rolled back; the target is unchanged');

    // Previous version: a file written by the old reader, with integers past 2^53 already rounded, is refused.
    const legacyRounded = await legacyTables(source);
    const rounded = legacyFile(legacyRounded, dump.schema, key);
    assert.throws(() => openBackup(rounded, key), /made before large integers/);
    say('✓ a file from the previous version with rounded integers is refused, with the reason');

    // ...and one whose integers are all safe is restored.
    const safeOnly = await legacyTablesSafe(source);
    const safe = legacyFile(safeOnly, dump.schema, key);
    const safeOpened = openBackup(safe, key);
    await restoreDatabase(target, { schema: safeOpened.header.schema, tables: safeOpened.tables, summary: safeOpened.header.tables }).then(() => undefined, (err: unknown) => {
      throw new Error(`the safe previous-version file did not restore: ${String(err)}`);
    });
    say('✓ a file from the previous version with only safe integers is restored');

    say('bigint drill: all checks passed');
  } finally {
    await target?.$disconnect();
    await source?.$disconnect();
    for (const name of made) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    await admin.$disconnect();
  }
}

/** The previous reader's rows: JSON numbers (rounded above 2^53), as the old `json_agg(t)` gave them. */
async function legacyTables(db: PrismaClient): Promise<{ name: string; rows: unknown[] }[]> {
  const rows = await db.$queryRawUnsafe<{ rows: unknown[] }[]>(`SELECT COALESCE(json_agg(t), '[]'::json) AS rows FROM bigint_probe t`);
  return [{ name: 'bigint_probe', rows: rows[0]?.rows ?? [] }];
}

/** The same table with the previous reader and only its safe integers. */
async function legacyTablesSafe(db: PrismaClient): Promise<{ name: string; rows: unknown[] }[]> {
  const rows = await db.$queryRawUnsafe<{ rows: unknown[] }[]>(
    `SELECT COALESCE(json_agg(t), '[]'::json) AS rows FROM (SELECT id, simhash, note FROM bigint_probe WHERE id BETWEEN -9007199254740991 AND 9007199254740991 AND (simhash IS NULL OR simhash BETWEEN -9007199254740991 AND 9007199254740991)) t`,
  );
  return [{ name: 'bigint_probe', rows: rows[0]?.rows ?? [] }];
}

main().catch((err) => {
  process.stderr.write(`bigint drill FAILED: ${(err as Error).stack ?? String(err)}\n`);
  process.exitCode = 1;
});
