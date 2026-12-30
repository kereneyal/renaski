import type { PrismaClient } from '../generated/prisma/client';
import { summarize, type DumpedTable, type TableSummary } from './format';
import { insertOrder, type ForeignKey } from './order';
import { quoteIdent, rowsQuery, type ColumnType } from './exact';

/*
 * Reading every row out of the database and writing them back (ADR 1005).
 * Through the app's own connection, so it works on the built-in database,
 * which ships no pg_dump. Every table of the session's schema (public, or a
 * restore's scratch schema, ADR 1082) is taken except
 * Prisma's own migration ledger; the restore replaces all of them in one
 * transaction and checks every table against the backup before it commits.
 */

const LEDGER = '_prisma_migrations';
/** Rows per INSERT: a big table goes in as several statements, not one huge parameter. */
const INSERT_CHUNK = 500;
const RESTORE_TIMEOUT_MS = 30 * 60_000;

type Db = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe' | '$transaction'>;
type Tx = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

const quote = quoteIdent;

async function tableNames(db: Tx): Promise<string[]> {
  const rows = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename <> $1 ORDER BY tablename`,
    LEDGER,
  );
  return rows.map((r) => r.name);
}

async function foreignKeys(db: Tx): Promise<ForeignKey[]> {
  return db.$queryRawUnsafe<ForeignKey[]>(
    `SELECT c.conrelid::regclass::text AS "from", c.confrelid::regclass::text AS "to"
       FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE c.contype = 'f' AND n.nspname = current_schema()`,
  ).then((rows) => rows.map((r) => ({ from: r.from.replace(/^"|"$/g, ''), to: r.to.replace(/^"|"$/g, '') })));
}

/** The newest migration this database has applied. */
async function schemaVersion(db: Tx): Promise<string> {
  const rows = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT migration_name AS name FROM ${LEDGER} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`,
  );
  return rows[0]?.name ?? 'none';
}

/** Every migration this database has applied, with its checksum, in name order: what a new backup's header carries (ADR 1082). */
async function appliedMigrations(db: Tx): Promise<{ name: string; checksum: string }[]> {
  return db.$queryRawUnsafe<{ name: string; checksum: string }[]>(
    `SELECT migration_name AS name, checksum FROM ${LEDGER} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
  );
}

/** The newest migration this database has applied: what a backup's header is compared with. */
export async function currentSchema(db: Tx): Promise<string> {
  return schemaVersion(db);
}

/** Every row of one table, a bigint past 2^53 as an exact string (see exact.ts). */
async function readTable(db: Tx, name: string): Promise<unknown[]> {
  const columns = await db.$queryRawUnsafe<ColumnType[]>(
    `SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`,
    name,
  );
  const rows = await db.$queryRawUnsafe<{ rows: unknown[] }[]>(rowsQuery(name, columns));
  return rows[0]?.rows ?? [];
}

export async function dumpDatabase(db: Db): Promise<{ schema: string; migrations: { name: string; checksum: string }[]; tables: DumpedTable[] }> {
  // One snapshot of the whole database: a write landing mid-dump cannot leave
  // a child row whose parent was read before it existed.
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const schema = await schemaVersion(tx);
      const migrations = await appliedMigrations(tx);
      const tables: DumpedTable[] = [];
      for (const name of await tableNames(tx)) tables.push({ name, rows: await readTable(tx, name) });
      return { schema, migrations, tables };
    },
    { timeout: RESTORE_TIMEOUT_MS, maxWait: 60_000 },
  );
}

class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreError';
  }
}

async function resetSequences(tx: Tx, table: string): Promise<void> {
  const cols = await tx.$queryRawUnsafe<{ col: string }[]>(
    `SELECT a.attname AS col FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::regclass AND pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%'`,
    quote(table),
  );
  for (const { col } of cols) {
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${quote(col)}) FROM ${quote(table)}), 0) + 1, false)`,
      quote(table),
      col,
    );
  }
}

/**
 * Replaces every row with the backup's, in one transaction. Refused when the
 * schema differs: restore into the same version, then let the next start
 * migrate it. Rolled back unless every table reads back exactly as backed up.
 */
export async function restoreDatabase(db: Db, backup: { schema: string; tables: DumpedTable[]; summary: TableSummary[] }): Promise<TableSummary[]> {
  return db.$transaction(
    async (tx) => {
      const here = await schemaVersion(tx);
      if (here !== backup.schema) throw new RestoreError(`this database is at migration ${here}, the backup at ${backup.schema}: restore into the same version`);
      const names = await tableNames(tx);
      const missing = backup.tables.map((t) => t.name).filter((n) => !names.includes(n));
      if (missing.length > 0) throw new RestoreError(`the backup has tables this database lacks: ${missing.join(', ')}`);
      const { order, cyclic } = insertOrder(names, await foreignKeys(tx));
      if (cyclic.length > 0) await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      if (names.length > 0) await tx.$executeRawUnsafe(`TRUNCATE ${names.map(quote).join(', ')} RESTART IDENTITY CASCADE`);
      const byName = new Map(backup.tables.map((t) => [t.name, t.rows]));
      for (const name of order) {
        const rows = byName.get(name) ?? [];
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          await tx.$executeRawUnsafe(
            `INSERT INTO ${quote(name)} SELECT * FROM json_populate_recordset(NULL::${quote(name)}, $1::json)`,
            JSON.stringify(rows.slice(i, i + INSERT_CHUNK)),
          );
        }
        await resetSequences(tx, name);
      }
      const after: DumpedTable[] = [];
      for (const t of backup.tables) after.push({ name: t.name, rows: await readTable(tx, t.name) });
      const check = summarize(after);
      for (const [i, s] of backup.summary.entries()) {
        if (check[i]?.hash !== s.hash) throw new RestoreError(`table ${s.name} did not read back as backed up (${check[i]?.rows ?? 0} of ${s.rows} rows)`);
      }
      return check;
    },
    { timeout: RESTORE_TIMEOUT_MS, maxWait: 60_000 },
  );
}

/**
 * The person's full deletion (ADR 1018): every table but the migration
 * ledger, emptied in one statement. Returns how many rows went.
 */
export async function eraseDatabase(db: Db): Promise<number> {
  return db.$transaction(
    async (tx) => {
      const names = await tableNames(tx);
      let rows = 0;
      for (const name of names) {
        const [row] = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM ${quote(name)}`);
        rows += Number(row?.n ?? 0);
      }
      if (names.length > 0) await tx.$executeRawUnsafe(`TRUNCATE ${names.map(quote).join(', ')} RESTART IDENTITY CASCADE`);
      return rows;
    },
    { timeout: RESTORE_TIMEOUT_MS, maxWait: 60_000 },
  );
}
