import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { newPrismaClient } from '../db-client';
import type { PrismaClient } from '../generated/prisma/client';
import { applyServerSchema } from '../migrate-start';
import { currentSchema, restoreDatabase } from './database';
import { BackupFormatError, BackupTooLargeError, openBackup } from './format';
import {
  diskEnough,
  isRefusal,
  MAX_RESTORE_FILE_BYTES,
  MAX_RESTORE_TEXT_BYTES,
  migrationChecksum,
  planRestore,
  previousSchemaName,
  scratchSchemaName,
  structureMismatch,
  type CarriedMigration,
  type PendingSwap,
  type RestoreRefusal,
  type RestoreRoute,
} from './restore-plan';
import { readPending, restoreDir, writePending } from './restore-files';

/*
 * The first half of a restore (ADR 1082): everything that can be done while
 * the live data stays as it is. The rows go into a scratch schema of the same
 * database, rebuilt at the backup's own point with this app's migration
 * runner, are checked there, and are brought forward with the runner. Only
 * when all of that succeeded is the swap written down for the next start,
 * which makes it with nothing else running (`restore-swap.ts`). On any failure
 * the scratch schema is dropped: the live data was never touched.
 */

const LEDGER = '_prisma_migrations';

export type StageFailure =
  | { code: 'refused'; refusal: RestoreRefusal }
  | { code: 'key'; message: string }
  | { code: 'damaged'; message: string }
  | { code: 'structure'; problems: string[] }
  | { code: 'disk'; freeBytes: number; needBytes: number; step: 'rows' | 'forward' }
  | { code: 'pending' }
  | { code: 'too-large'; limitBytes: number }
  | { code: 'failed'; step: 'rebuild' | 'rows' | 'forward' | 'check'; message: string };

export interface StageMeasures {
  /** The size of the restored schema once its rows are in, measured. */
  restoredBytes: number;
  /** The size of the live schema, measured: what the swap keeps until the person decides. */
  liveBytes: number;
  freeBytes: number | null;
}

export type StageResult = { ok: true; pending: PendingSwap; route: RestoreRoute; measures: StageMeasures; rows: number } | { ok: false; failure: StageFailure };

export interface StageIo {
  /** The live database's address (its `public` schema). */
  databaseUrl: string;
  migrationsDir: string;
  dataDir: string;
  /** Free bytes on the disk the database writes to, or null when that disk is not ours to measure (an outside server). */
  freeBytes: () => number | null;
  /** Tests and the drill: stop after a step, as a crash there would. */
  failAfter?: 'rebuild' | 'rows' | 'forward';
  now?: () => Date;
  /** Tests and the drill: a lower bound on the unpacked rows than the page's. */
  maxTextBytes?: number;
}

/** This app's migrations, with the checksum the runner gives each. */
export function readCarried(migrationsDir: string): CarriedMigration[] {
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(migrationsDir, e.name, 'migration.sql')))
    .map((e) => ({ name: e.name, checksum: migrationChecksum(fs.readFileSync(path.join(migrationsDir, e.name, 'migration.sql'))) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function withSchema(databaseUrl: string, schema: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The size of every table of one schema, indexes and TOAST included. */
export async function schemaBytes(db: Pick<PrismaClient, '$queryRawUnsafe'>, schema: string): Promise<number> {
  const [row] = await db.$queryRawUnsafe<{ n: bigint | null }[]>(
    `SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::bigint AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = $1 AND c.relkind IN ('r', 'm', 'p')`,
    schema,
  );
  return Number(row?.n ?? 0);
}

async function tableShapes(db: Pick<PrismaClient, '$queryRawUnsafe'>, schema: string): Promise<{ name: string; columns: string[] }[]> {
  const rows = await db.$queryRawUnsafe<{ t: string; c: string }[]>(
    `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = $1 AND table_name <> $2 ORDER BY table_name, ordinal_position`,
    schema,
    LEDGER,
  );
  const tables = new Map<string, string[]>();
  for (const { t, c } of rows) tables.set(t, [...(tables.get(t) ?? []), c]);
  return [...tables].map(([name, columns]) => ({ name, columns }));
}

/** A folder holding only the migrations up to the backup's point, for the runner to rebuild that point. */
function baseFolder(migrationsDir: string, base: readonly string[], into: string): void {
  fs.mkdirSync(into, { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(migrationsDir, 'migration_lock.toml'), path.join(into, 'migration_lock.toml'));
  for (const name of base) {
    fs.mkdirSync(path.join(into, name));
    fs.copyFileSync(path.join(migrationsDir, name, 'migration.sql'), path.join(into, name, 'migration.sql'));
  }
}

/**
 * Stage a restore of `file` opened with `key`. Every check runs before the
 * live data could change: the key and the file (the cipher's tag and every
 * table's hash), the route, the disk, the rebuilt point's tables and columns,
 * the rows read back, the forward migrations.
 */
export async function stageRestore(file: Buffer, key: Buffer, io: StageIo): Promise<StageResult> {
  if (readPending(io.dataDir)) return { ok: false, failure: { code: 'pending' } };
  if (file.length > MAX_RESTORE_FILE_BYTES) return { ok: false, failure: { code: 'too-large', limitBytes: MAX_RESTORE_FILE_BYTES } };
  let opened: ReturnType<typeof openBackup>;
  try {
    opened = openBackup(file, key, { maxTextBytes: io.maxTextBytes ?? MAX_RESTORE_TEXT_BYTES });
  } catch (err) {
    if (err instanceof BackupTooLargeError) return { ok: false, failure: { code: 'too-large', limitBytes: err.limitBytes } };
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, failure: { code: /another key/.test(message) ? 'key' : 'damaged', message } };
  }
  const route = planRestore(opened.header, readCarried(io.migrationsDir));
  if (isRefusal(route)) return { ok: false, failure: { code: 'refused', refusal: route } };
  const rows = opened.tables.reduce((n, t) => n + t.rows.length, 0);

  const now = io.now?.() ?? new Date();
  const token = randomBytes(6).toString('hex');
  const scratch = scratchSchemaName(token);
  const scratchUrl = withSchema(io.databaseUrl, scratch);
  const work = path.join(restoreDir(io.dataDir), `base-${token}`);
  const live = newPrismaClient(io.databaseUrl);
  let restored: PrismaClient | null = null;
  let step: 'rebuild' | 'rows' | 'forward' | 'check' = 'rebuild';
  try {
    const liveBytes = await schemaBytes(live, 'public');
    // The rows as text are what the schema holds at the least; checked again, measured, once they are in.
    const rowsText = opened.tables.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t.rows)), 0);
    const free = io.freeBytes();
    if (free !== null && !diskEnough(free, rowsText)) return { ok: false, failure: { code: 'disk', freeBytes: free, needBytes: rowsText, step: 'rows' } };

    await live.$executeRawUnsafe(`CREATE SCHEMA ${quoteIdent(scratch)}`);
    baseFolder(io.migrationsDir, route.base, work);
    await applyServerSchema({ databaseUrl: scratchUrl, migrationsDir: work });
    if (io.failAfter === 'rebuild') throw new Error('stopped after the rebuild (test)');

    const problems = structureMismatch(await tableShapes(live, scratch), opened.tables);
    if (problems.length > 0) {
      await dropScratch(live, scratch);
      return { ok: false, failure: { code: 'structure', problems } };
    }

    step = 'rows';
    restored = newPrismaClient(scratchUrl);
    if ((await currentSchema(restored)) !== route.point) throw new Error(`the rebuilt schema is not at ${route.point}`);
    await restoreDatabase(restored, { schema: opened.header.schema, tables: opened.tables, summary: opened.header.tables });
    if (io.failAfter === 'rows') throw new Error('stopped after the rows (test)');

    // A forward migration may rewrite a table: at most the restored schema's size again, measured, not assumed.
    const restoredBytes = await schemaBytes(live, scratch);
    const freeNow = io.freeBytes();
    if (route.forward.length > 0 && freeNow !== null && !diskEnough(freeNow, restoredBytes)) {
      await dropScratch(live, scratch);
      return { ok: false, failure: { code: 'disk', freeBytes: freeNow, needBytes: restoredBytes, step: 'forward' } };
    }

    step = 'forward';
    if (route.forward.length > 0) await applyServerSchema({ databaseUrl: scratchUrl, migrationsDir: io.migrationsDir });
    if (io.failAfter === 'forward') throw new Error('stopped after the forward migrations (test)');

    step = 'check';
    const carriedNow = readCarried(io.migrationsDir);
    const finalMigration = carriedNow.at(-1)!.name;
    const ledger = await restored.$queryRawUnsafe<{ name: string; checksum: string; finished: boolean }[]>(
      `SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished FROM ${LEDGER} WHERE rolled_back_at IS NULL ORDER BY migration_name`,
    );
    const wanted = carriedNow.map((m) => `${m.name}:${m.checksum}`).join('\n');
    const got = ledger.map((m) => `${m.name}:${m.checksum}`).join('\n');
    if (got !== wanted || ledger.some((m) => !m.finished)) throw new Error('the restored schema did not end at this version');

    const pending: PendingSwap = {
      v: 1,
      kind: 'restore',
      incoming: scratch,
      outgoingAs: previousSchemaName(now),
      finalMigration,
      stagedAt: now.toISOString(),
      backup: { createdAt: opened.header.createdAt, point: route.point, rows, evidence: route.evidence },
    };
    writePending(io.dataDir, pending);
    return { ok: true, pending, route, measures: { restoredBytes: await schemaBytes(live, scratch), liveBytes, freeBytes: io.freeBytes() }, rows };
  } catch (err) {
    await dropScratch(live, scratch);
    const message = err instanceof BackupFormatError || err instanceof Error ? err.message : String(err);
    return { ok: false, failure: { code: 'failed', step, message } };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    await restored?.$disconnect().catch(() => undefined);
    await live.$disconnect().catch(() => undefined);
  }
}

/** Drop a scratch schema this stage made. Only a restore's own name is ever dropped (restore-plan.ts). */
async function dropScratch(db: Pick<PrismaClient, '$executeRawUnsafe'>, schema: string): Promise<void> {
  await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`).catch(() => undefined);
}
