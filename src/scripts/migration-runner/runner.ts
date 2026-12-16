// The migration runner (ADR 1067, phase 2): `prisma migrate deploy` for
// PostgreSQL, written over `pg` so that one day the schema engine need not ship.
// Wired in desktop mode only (ADR 1068): the launcher's `desktop-migrate.js`
// applies with it, and the desktop worker's `init.ts:applySchema` checks with
// it (`checkMigrations`, read only). Every other install keeps running
// `prisma migrate deploy`.
//
// It does what prisma-engines c2990dca does, step by step:
//   1. read every directory of the folder and its migration.sql, and
//      migration_lock.toml (Prisma's TypeScript side, listMigrations.ts);
//   2. one session, `search_path` set to the URL's schema (quaint);
//   3. `SELECT pg_advisory_lock(72707369)`, given up after 10 s, never released
//      by hand: the lock ends with the session (flavour/postgres.rs);
//   4. create `_prisma_migrations` when it is missing and the schema holds no
//      other table, else refuse (P3005) (sql_migration_persistence.rs);
//   5. read the ledger ordered by started_at; refuse a failed row (P3009);
//   6. for each pending migration, in name order: INSERT its row (id, checksum,
//      started_at, migration_name), run the script as ONE simple-protocol
//      query — PostgreSQL runs a multi-statement simple query as one implicit
//      transaction, which is the only transaction Prisma has —, then
//      applied_steps_count + 1, then finished_at; on an error, write the error
//      into `logs` and stop (apply_migrations.rs).
// The planner adds the refusals Prisma does not make (plan.ts).
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';
import {
  CREATE_LEDGER_SQL,
  LEDGER_TABLE,
  LOCK_TIMEOUT_MS,
  PRISMA_MIGRATE_LOCK_KEY,
  describeRefusals,
  isIgnoredTable,
  planMigrations,
  type DatabaseState,
  type LedgerColumn,
  type LedgerRow,
  type Lockfile,
  type MigrationSource,
  type OutOfOrder,
  type Plan,
  type Refusal,
} from './plan';

export interface RunOptions {
  databaseUrl: string;
  /** The folder that holds one directory per migration and migration_lock.toml. */
  migrationsDir: string;
  lockTimeoutMs?: number;
  /** Told each step, for a log. */
  onEvent?: (event: RunEvent) => void;
  /**
   * Asked once the plan is ready, with the lock held and before the first row
   * is written: a throw stops the run with nothing applied. The desktop path
   * holds the plan to what the launcher's guard expected and to the checked
   * copy it kept (ADR 1068). The only write before it is the ledger table
   * itself, and only in a schema that holds no other table.
   */
  beforeApply?: (check: BeforeApply) => void | Promise<void>;
}

export interface BeforeApply {
  pending: string[];
  /** The ledger rows the plan was made from. */
  ledger: readonly LedgerRow[];
  /** The other ordinary tables of the schema. */
  otherTables: readonly string[];
}

export type RunEvent =
  | { kind: 'locked' }
  | { kind: 'ledger-created' }
  | { kind: 'applying'; migration: string }
  | { kind: 'applied'; migration: string }
  | { kind: 'out-of-order'; migration: string; after: string };

export interface RunResult {
  applied: string[];
  outOfOrder: OutOfOrder[];
}

export class MigrationRefusedError extends Error {
  constructor(readonly refusals: Refusal[]) {
    super(`migrations refused:\n${describeRefusals(refusals).join('\n')}`);
    this.name = 'MigrationRefusedError';
  }
}

export class MigrationFailedError extends Error {
  constructor(
    readonly migration: string,
    readonly databaseErrorCode: string,
    readonly logs: string,
  ) {
    super(logs);
    this.name = 'MigrationFailedError';
  }
}

export class LockTimeoutError extends Error {
  constructor(ms: number) {
    super(`Timed out trying to acquire a postgres advisory lock (SELECT pg_advisory_lock(${PRISMA_MIGRATE_LOCK_KEY})). Timeout: ${ms}ms.`);
    this.name = 'LockTimeoutError';
  }
}

/** Every directory of the folder with its migration.sql (null when unreadable), and the lock file, as Prisma's CLI reads them. */
export async function readMigrationsFolder(dir: string): Promise<{ sources: MigrationSource[]; lockfile: Lockfile }> {
  const lockfile = await readFile(path.join(dir, 'migration_lock.toml'), 'utf-8').catch(() => null);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const sources: MigrationSource[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sql = await readFile(path.join(dir, entry.name, 'migration.sql'), 'utf-8').catch(() => null);
    sources.push({ name: entry.name, sql });
  }
  return { sources, lockfile };
}

/** The schema Prisma would use: the URL's `schema` parameter, else public. */
export function schemaOf(databaseUrl: string): string {
  const schema = new URL(databaseUrl).searchParams.get('schema');
  return schema && schema.length > 0 ? schema : 'public';
}

/** The URL without the parameters `pg` would misread (`schema` is Prisma's own). */
function pgConnectionString(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.delete('schema');
  return url.toString();
}

/** The text Prisma writes into `logs` for a failed script (user-facing error P3018, `ApplyMigrationError`). */
export function failureLogs(migration: string, code: string, message: string): string {
  return `A migration failed to apply. New migrations cannot be applied before the error is recovered from. Read more about how to resolve migration issues in a production database: https://pris.ly/d/migrate-resolve\n\nMigration name: ${migration}\n\nDatabase error code: ${code}\n\nDatabase error:\n${message}\n`;
}

async function readState(client: Client, schema: string): Promise<DatabaseState> {
  const tables = await client.query<{ table_name: string }>(
    `SELECT tbl.relname AS table_name FROM pg_class AS tbl INNER JOIN pg_namespace AS namespace ON namespace.oid = tbl.relnamespace WHERE tbl.relkind = 'r' AND namespace.nspname = $1`,
    [schema],
  );
  const names = tables.rows.map((r) => r.table_name);
  if (!names.includes(LEDGER_TABLE)) return { ledgerColumns: null, ledger: [], otherTables: names };
  const columns = await client.query<{ column_name: string; data_type: string; character_maximum_length: number | null; is_nullable: string }>(
    `SELECT column_name, data_type, character_maximum_length, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
    [schema, LEDGER_TABLE],
  );
  const ledgerColumns: LedgerColumn[] = columns.rows.map((c) => ({
    name: c.column_name,
    dataType: c.data_type,
    maxLength: c.character_maximum_length,
    nullable: c.is_nullable === 'YES',
  }));
  return { ledgerColumns, ledger: await readLedger(client), otherTables: names.filter((n) => n !== LEDGER_TABLE) };
}

async function readLedger(client: Client): Promise<LedgerRow[]> {
  const rows = await client.query<{
    id: string;
    checksum: string;
    finished_at: Date | null;
    migration_name: string;
    logs: string | null;
    rolled_back_at: Date | null;
    started_at: Date;
    applied_steps_count: number;
  }>(`SELECT id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count FROM ${LEDGER_TABLE} ORDER BY started_at ASC`);
  return rows.rows.map((r) => ({
    id: r.id,
    checksum: r.checksum,
    finishedAt: r.finished_at,
    migrationName: r.migration_name,
    logs: r.logs,
    rolledBackAt: r.rolled_back_at,
    startedAt: r.started_at,
    appliedStepsCount: r.applied_steps_count,
  }));
}

async function acquireLock(client: Client, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LockTimeoutError(ms)), ms);
  });
  try {
    await Promise.race([client.query(`SELECT pg_advisory_lock(${PRISMA_MIGRATE_LOCK_KEY})`), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a deploy would do, read only: no lock, no ledger created, no row
 * written. A schema with no ledger is planned as Prisma would plan it after
 * creating one. The desktop worker asks it on every start (ADR 1068).
 */
export async function checkMigrations(options: Pick<RunOptions, 'databaseUrl' | 'migrationsDir'>): Promise<Plan> {
  const { sources, lockfile } = await readMigrationsFolder(options.migrationsDir);
  const schema = schemaOf(options.databaseUrl);
  const client = new Client({ connectionString: pgConnectionString(options.databaseUrl) });
  await client.connect();
  try {
    await client.query(`SET search_path = "${schema.replace(/"/g, '""')}"`);
    return planMigrations(sources, await readState(client, schema), lockfile);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Apply the pending migrations of `migrationsDir`, or refuse. Throws `MigrationRefusedError`, `MigrationFailedError` or `LockTimeoutError`. */
export async function runMigrations(options: RunOptions): Promise<RunResult> {
  const emit = options.onEvent ?? (() => undefined);
  const { sources, lockfile } = await readMigrationsFolder(options.migrationsDir);
  const schema = schemaOf(options.databaseUrl);
  const client = new Client({ connectionString: pgConnectionString(options.databaseUrl) });
  await client.connect();
  try {
    await client.query(`SET search_path = "${schema.replace(/"/g, '""')}"`);
    await acquireLock(client, options.lockTimeoutMs ?? LOCK_TIMEOUT_MS);
    emit({ kind: 'locked' });

    // Prisma initializes before it plans: a missing ledger in an empty schema is created first.
    let state = await readState(client, schema);
    if (state.ledgerColumns === null && state.otherTables.every(isIgnoredTable)) {
      await client.query(CREATE_LEDGER_SQL);
      emit({ kind: 'ledger-created' });
      state = await readState(client, schema);
    }

    const plan = planMigrations(sources, state, lockfile);
    if (plan.status === 'refused') throw new MigrationRefusedError(plan.refusals);
    for (const o of plan.outOfOrder) emit({ kind: 'out-of-order', migration: o.migration, after: o.after });
    await options.beforeApply?.({ pending: plan.pending.map((m) => m.name), ledger: state.ledger, otherTables: state.otherTables });

    const applied: string[] = [];
    for (const migration of plan.pending) {
      emit({ kind: 'applying', migration: migration.name });
      const id = randomUUID();
      await client.query(`INSERT INTO ${LEDGER_TABLE} (id, checksum, started_at, migration_name) VALUES ($1, $2, $3, $4)`, [
        id,
        migration.checksum,
        new Date(),
        migration.name,
      ]);
      try {
        // No parameters: `pg` sends the simple protocol, so every statement of the file runs in one implicit transaction.
        await client.query(migration.sql);
      } catch (err) {
        const code = (err as { code?: string }).code ?? 'none';
        const logs = failureLogs(migration.name, code, err instanceof Error ? err.message : String(err));
        await client.query(`UPDATE ${LEDGER_TABLE} SET logs = $1 WHERE id = $2`, [logs, id]);
        throw new MigrationFailedError(migration.name, code, logs);
      }
      await client.query(`UPDATE ${LEDGER_TABLE} SET applied_steps_count = (applied_steps_count + 1) WHERE id = $1`, [id]);
      await client.query(`UPDATE ${LEDGER_TABLE} SET finished_at = $1 WHERE id = $2`, [new Date(), id]);
      applied.push(migration.name);
      emit({ kind: 'applied', migration: migration.name });
    }
    return { applied, outOfOrder: plan.outOfOrder };
  } finally {
    // Closing the session is what releases the advisory lock, as it is for Prisma.
    await client.end().catch(() => undefined);
  }
}
