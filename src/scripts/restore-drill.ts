// ADR 1070: refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names, before anything opens it.
import './drill-guard';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { newPrismaClient } from '../db-client';
import type { PrismaClient } from '../generated/prisma/client';
import { config } from '../config';
import { SMOKE_BOT_TOKEN } from './smoke-fixtures';
import { PRISMA_CLI_ENV } from '../prisma-env';
import { dumpDatabase, restoreDatabase } from '../backup/database';
import { keyFromRecoveryCode, newBackupKey, openBackup, recoveryCode, sealBackup, summarize } from '../backup/format';

/*
 * `npm run drill:restore` (ADR 1005, spec §9.4 / §13.7): the backup made from
 * DATABASE_URL is restored into a scratch database built from the same
 * migrations, and every table must read back identically. Then a tampered
 * file and a wrong key must both be refused. The scratch database is dropped
 * at the end, whatever happened. The source database is only read.
 *
 * Needs a role that may CREATE DATABASE (CI's service user, the built-in
 * database's own user). Never touches the secret store: the key is made here.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function main(): Promise<void> {
  const source = newPrismaClient(config.DATABASE_URL);
  const scratchName = `restore_drill_${randomBytes(4).toString('hex')}`;
  const scratchUrl = withDatabase(config.DATABASE_URL, scratchName);
  let scratch: PrismaClient | null = null;
  try {
    const dump = await dumpDatabase(source);
    const rows = dump.tables.reduce((n, t) => n + t.rows.length, 0);
    assert.ok(rows > 0, 'the drill needs a database with rows in it (run it after the route smoke)');
    const key = newBackupKey();
    const file = sealBackup(dump.tables, { schema: dump.schema, createdAt: new Date() }, key);
    say(`✓ backup sealed: ${dump.tables.length} tables, ${rows} rows, ${file.length} bytes`);

    assert.equal(file.includes(Buffer.from('Backend Engineer')), false, 'no plain text from the database in the file');
    // P0-3b: a channel secret lives in the secret store; the route smoke added one, and it is in no backup.
    assert.equal(JSON.stringify(dump.tables).includes(SMOKE_BOT_TOKEN.split(':')[1]!), false, 'no channel secret in the backup');
    say('✓ the file holds no readable row');

    await source.$executeRawUnsafe(`CREATE DATABASE "${scratchName}"`);
    execSync('npx prisma migrate deploy', { env: { ...process.env, ...PRISMA_CLI_ENV, DATABASE_URL: scratchUrl }, stdio: 'ignore' });
    scratch = newPrismaClient(scratchUrl);

    const opened = openBackup(file, keyFromRecoveryCode(recoveryCode(key)));
    const restored = await restoreDatabase(scratch, { schema: opened.header.schema, tables: opened.tables, summary: opened.header.tables });
    assert.deepEqual(restored, summarize(dump.tables));
    say('✓ restored into a fresh database: every table reads back identically');

    const again = await dumpDatabase(scratch);
    assert.deepEqual(summarize(again.tables), summarize(dump.tables));
    say('✓ a backup of the restored database matches the original');

    const tampered = Buffer.from(file);
    tampered[tampered.length - 40] = tampered[tampered.length - 40]! ^ 0xff;
    assert.throws(() => openBackup(tampered, key), /changed or damaged/);
    assert.throws(() => openBackup(file, newBackupKey()), /another key/);
    say('✓ a tampered file and a wrong key are refused');

    say('restore drill: all checks passed');
  } finally {
    await scratch?.$disconnect();
    await source.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`).catch(() => undefined);
    await source.$disconnect();
  }
}

main().catch((err) => {
  process.stderr.write(`restore drill FAILED: ${(err as Error).stack ?? String(err)}\n`);
  process.exitCode = 1;
});
