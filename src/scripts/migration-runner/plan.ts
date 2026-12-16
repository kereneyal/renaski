// The migration planner (ADR 1067, phase 1). Pure: it is handed the migration
// directories as read, the `_prisma_migrations` ledger as read and the shape of
// that table, and decides what a deploy would apply or why it must not run.
//
// It mirrors what `prisma migrate deploy` does on PostgreSQL (Prisma 6.19.3,
// engines c2990dca — see the ADR for the source lines), and refuses more than
// Prisma does in four places, each on purpose: a migration changed after it was
// applied, a ledger row no directory explains, a directory without a readable
// `migration.sql`, and a ledger table whose columns are not Prisma's.
//
// Only the runner imports it. Its compiled form ships in the desktop payload
// alone among this folder's files with `runner.js` (`packaging/allowlist.ts`),
// since the desktop path migrates with it (ADR 1068).
import { createHash } from 'node:crypto';

/** The key `prisma migrate deploy` locks with on PostgreSQL: `SELECT pg_advisory_lock(72707369)`. */
export const PRISMA_MIGRATE_LOCK_KEY = 72707369;

/** How long Prisma waits for that lock before giving up (`ADVISORY_LOCK_TIMEOUT`, 10 s). */
export const LOCK_TIMEOUT_MS = 10_000;

export const LEDGER_TABLE = '_prisma_migrations';

/** Prisma's own DDL for the ledger on PostgreSQL, word for word (`create_migrations_table`). */
export const CREATE_LEDGER_SQL = `CREATE TABLE _prisma_migrations (
    id                      VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum                VARCHAR(64) NOT NULL,
    finished_at             TIMESTAMPTZ,
    migration_name          VARCHAR(255) NOT NULL,
    logs                    TEXT,
    rolled_back_at          TIMESTAMPTZ,
    started_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_steps_count     INTEGER NOT NULL DEFAULT 0
);
`;

export interface LedgerColumn {
  name: string;
  /** `information_schema.columns.data_type`. */
  dataType: string;
  /** `character_maximum_length`, or null. */
  maxLength: number | null;
  nullable: boolean;
}

/** The ledger as `CREATE_LEDGER_SQL` makes it. Any other shape is a version this planner does not know. */
export const EXPECTED_LEDGER_COLUMNS: readonly LedgerColumn[] = [
  { name: 'id', dataType: 'character varying', maxLength: 36, nullable: false },
  { name: 'checksum', dataType: 'character varying', maxLength: 64, nullable: false },
  { name: 'finished_at', dataType: 'timestamp with time zone', maxLength: null, nullable: true },
  { name: 'migration_name', dataType: 'character varying', maxLength: 255, nullable: false },
  { name: 'logs', dataType: 'text', maxLength: null, nullable: true },
  { name: 'rolled_back_at', dataType: 'timestamp with time zone', maxLength: null, nullable: true },
  { name: 'started_at', dataType: 'timestamp with time zone', maxLength: null, nullable: false },
  { name: 'applied_steps_count', dataType: 'integer', maxLength: null, nullable: false },
];

/** Tables Prisma does not count when it asks whether a schema is empty (PostGIS's, `table_should_be_ignored`). */
const IGNORED_TABLES = /^(?:spatial_ref_sys|geometry_columns|geography_columns|raster_columns|raster_overviews)$/i;

/** Whether Prisma leaves this table out when it asks whether a schema is empty. */
export function isIgnoredTable(name: string): boolean {
  return IGNORED_TABLES.test(name);
}

/**
 * The names this planner can order without a locale. Prisma sorts the
 * directories with `localeCompare`; for names of this shape that order and the
 * code-unit order agree (a test holds every current name to it), so the plan
 * does not depend on the machine's language.
 */
const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+$/;

/** The longest name the ledger column holds. */
const MAX_NAME_LENGTH = 255;

/** One directory of the migrations folder: its name, and its `migration.sql` — null when it is missing or unreadable. */
export interface MigrationSource {
  name: string;
  sql: string | null;
}

/** One `_prisma_migrations` row, as read. */
export interface LedgerRow {
  id: string;
  checksum: string;
  finishedAt: Date | null;
  migrationName: string;
  logs: string | null;
  rolledBackAt: Date | null;
  startedAt: Date;
  appliedStepsCount: number;
}

/** What the database holds before a deploy. */
export interface DatabaseState {
  /** The ledger's columns, or null when there is no `_prisma_migrations` table. */
  ledgerColumns: readonly LedgerColumn[] | null;
  /** Its rows, ordered by `started_at` as Prisma reads them. Empty without a table. */
  ledger: readonly LedgerRow[];
  /** The other ordinary tables of the schema (`relkind = 'r'`). */
  otherTables: readonly string[];
}

/** `migration_lock.toml`, or null when the folder has none. */
export type Lockfile = string | null;

export type MigrationStatus =
  /** A finished row, not rolled back, whose checksum matches. */
  | 'applied'
  /** No row; or every row rolled back (Prisma applies it again). */
  | 'pending'
  /** A row with neither `finished_at` nor `rolled_back_at`: failed, or a run that stopped. */
  | 'failed'
  /** Applied, but the file no longer hashes to the stored checksum. */
  | 'modified'
  /** A directory with no readable `migration.sql`. */
  | 'missing'
  /** A ledger row no directory names. */
  | 'unknown';

export interface MigrationEntry {
  name: string;
  status: MigrationStatus;
  /** Rows that were rolled back for this name (they no longer count as applied). */
  rolledBack: number;
}

export type RefusalKind =
  | 'lockfile-provider'
  | 'ledger-unsupported'
  | 'schema-not-empty'
  | 'failed'
  | 'modified'
  | 'unknown'
  | 'missing'
  | 'ordering';

export interface Refusal {
  kind: RefusalKind;
  /** The migration it is about, when it is about one. */
  migration?: string;
  detail: string;
}

/** A pending migration that sorts before one already applied: Prisma applies it, and so does this plan. */
export interface OutOfOrder {
  migration: string;
  /** The latest applied migration it sorts before. */
  after: string;
}

export type Plan =
  | {
      status: 'ready';
      /** Create the ledger first (`CREATE_LEDGER_SQL`). */
      createLedger: boolean;
      /** What to apply, in order, each with its script. */
      pending: { name: string; sql: string; checksum: string }[];
      entries: MigrationEntry[];
      outOfOrder: OutOfOrder[];
    }
  | { status: 'refused'; refusals: Refusal[]; entries: MigrationEntry[] };

/** Prisma's checksum: SHA-256 of the script's UTF-8 bytes, 64 lowercase hex digits (`render_checksum`). */
export function checksumOf(sql: string): string {
  return createHash('sha256').update(sql, 'utf8').digest('hex');
}

/** The pre-2021 format Prisma still accepts: each byte in hex without its leading zero (prisma-engines #1887). */
function unpaddedChecksum(sql: string): string {
  return [...createHash('sha256').update(sql, 'utf8').digest()].map((byte) => byte.toString(16)).join('');
}

/**
 * Whether a script matches a stored checksum, as `script_matches_checksum`
 * decides it: the script as it is, with CRLF made LF, or with LF made CRLF;
 * against a stored value of 64 characters in the padded format, of any other
 * non-empty length in the old one.
 */
export function checksumMatches(sql: string, stored: string): boolean {
  const variants = [sql, sql.replace(/\r\n/g, '\n'), sql.replace(/\n/g, '\r\n')];
  const old = stored.length !== 0 && stored.length !== 64;
  return variants.some((script) => (old ? unpaddedChecksum(script) : checksumOf(script)) === stored);
}

/** Code-unit order: equal to Prisma's `localeCompare` for every name `MIGRATION_NAME` admits. */
export function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The provider `migration_lock.toml` names, read as Prisma reads it (`provider = "…"`), or null. */
export function lockfileProvider(lockfile: Lockfile): string | null {
  if (lockfile === null) return null;
  const match = /^\s*provider\s*=\s*"([^"]*)"\s*$/m.exec(lockfile);
  return match ? (match[1] ?? null) : null;
}

/** Each column that differs from Prisma's ledger, in words; empty when the shape is Prisma's. */
export function ledgerShapeProblems(columns: readonly LedgerColumn[]): string[] {
  const problems: string[] = [];
  const byName = new Map(columns.map((c) => [c.name, c]));
  for (const want of EXPECTED_LEDGER_COLUMNS) {
    const got = byName.get(want.name);
    if (!got) {
      problems.push(`column ${want.name} is missing`);
      continue;
    }
    if (got.dataType !== want.dataType || got.maxLength !== want.maxLength || got.nullable !== want.nullable) {
      problems.push(
        `column ${want.name} is ${got.dataType}${got.maxLength === null ? '' : `(${got.maxLength})`}${got.nullable ? ' null' : ' not null'}, not ${want.dataType}${want.maxLength === null ? '' : `(${want.maxLength})`}${want.nullable ? ' null' : ' not null'}`,
      );
    }
  }
  for (const c of columns) if (!EXPECTED_LEDGER_COLUMNS.some((w) => w.name === c.name)) problems.push(`column ${c.name} is not Prisma's`);
  return problems;
}

/**
 * What a deploy would do. The order of the checks is Prisma's where Prisma has
 * the check (lock file, then an empty schema or a ledger, then failed rows),
 * and every refusal found is reported, not only the first.
 */
export function planMigrations(sources: readonly MigrationSource[], db: DatabaseState, lockfile: Lockfile): Plan {
  const refusals: Refusal[] = [];

  const provider = lockfileProvider(lockfile);
  if (provider !== null && provider !== 'postgresql') {
    refusals.push({ kind: 'lockfile-provider', detail: `migration_lock.toml names "${provider}", not "postgresql"` });
  }

  const createLedger = db.ledgerColumns === null;
  if (createLedger) {
    const counted = db.otherTables.filter((t) => !isIgnoredTable(t));
    if (counted.length > 0) {
      refusals.push({
        kind: 'schema-not-empty',
        detail: `the schema holds ${counted.length} table(s) but no ${LEDGER_TABLE}: Prisma refuses this as P3005 (baseline it first)`,
      });
    }
  } else {
    for (const problem of ledgerShapeProblems(db.ledgerColumns ?? [])) {
      refusals.push({ kind: 'ledger-unsupported', detail: `${LEDGER_TABLE}: ${problem}` });
    }
  }

  // The folder.
  const seen = new Set<string>();
  for (const s of sources) {
    if (seen.has(s.name)) refusals.push({ kind: 'ordering', migration: s.name, detail: `${s.name} is listed twice` });
    seen.add(s.name);
    if (!MIGRATION_NAME.test(s.name) || s.name.length > MAX_NAME_LENGTH) {
      refusals.push({
        kind: 'ordering',
        migration: s.name,
        detail: `${s.name} is not a name of the form <14 digits>_<lowercase words>: its place in the order would depend on the machine's language`,
      });
    }
  }
  const ordered = [...sources].sort((a, b) => compareNames(a.name, b.name));

  // The ledger, by name.
  const rowsByName = new Map<string, LedgerRow[]>();
  for (const row of db.ledger) {
    const list = rowsByName.get(row.migrationName) ?? [];
    list.push(row);
    rowsByName.set(row.migrationName, list);
  }

  // Prisma's P3009: a row neither finished nor rolled back stops everything.
  for (const row of db.ledger) {
    if (row.finishedAt === null && row.rolledBackAt === null) {
      refusals.push({
        kind: 'failed',
        migration: row.migrationName,
        detail: `${row.migrationName} started at ${row.startedAt.toISOString()} and never finished${row.logs && row.logs.trim() ? ' (it failed)' : ' (the run stopped)'}: Prisma refuses this as P3009 until it is resolved`,
      });
    }
  }

  const entries: MigrationEntry[] = [];
  const pending: { name: string; sql: string; checksum: string }[] = [];

  for (const source of ordered) {
    const rows = rowsByName.get(source.name) ?? [];
    const active = rows.filter((r) => r.rolledBackAt === null);
    const rolledBack = rows.length - active.length;
    const finished = active.filter((r) => r.finishedAt !== null);
    if (active.length > 1) {
      refusals.push({
        kind: 'ordering',
        migration: source.name,
        detail: `${source.name} has ${active.length} ledger rows that are not rolled back: it cannot have been applied more than once`,
      });
    }
    if (source.sql === null) {
      entries.push({ name: source.name, status: 'missing', rolledBack });
      refusals.push({ kind: 'missing', migration: source.name, detail: `${source.name}/migration.sql is missing or unreadable` });
      continue;
    }
    if (active.some((r) => r.finishedAt === null)) {
      entries.push({ name: source.name, status: 'failed', rolledBack });
      continue;
    }
    if (finished.length > 0) {
      const row = finished[0] as LedgerRow;
      if (!checksumMatches(source.sql, row.checksum)) {
        entries.push({ name: source.name, status: 'modified', rolledBack });
        refusals.push({
          kind: 'modified',
          migration: source.name,
          detail: `${source.name}/migration.sql was changed after it was applied (stored ${row.checksum.slice(0, 12)}…, now ${checksumOf(source.sql).slice(0, 12)}…)`,
        });
      } else {
        entries.push({ name: source.name, status: 'applied', rolledBack });
      }
      continue;
    }
    entries.push({ name: source.name, status: 'pending', rolledBack });
    pending.push({ name: source.name, sql: source.sql, checksum: checksumOf(source.sql) });
  }

  // Rows no directory explains (rolled-back rows do not count: Prisma ignores them too).
  for (const [name, rows] of rowsByName) {
    if (seen.has(name)) continue;
    const active = rows.filter((r) => r.rolledBackAt === null);
    if (active.length === 0) continue;
    entries.push({ name, status: active.some((r) => r.finishedAt === null) ? 'failed' : 'unknown', rolledBack: rows.length - active.length });
    if (active.some((r) => r.finishedAt !== null)) {
      refusals.push({ kind: 'unknown', migration: name, detail: `${name} is in ${LEDGER_TABLE} but not in the migrations folder` });
    }
  }

  if (refusals.length > 0) return { status: 'refused', refusals, entries };

  const applied = entries.filter((e) => e.status === 'applied').map((e) => e.name);
  const latestApplied = applied.length > 0 ? applied.reduce((a, b) => (compareNames(a, b) >= 0 ? a : b)) : null;
  const outOfOrder =
    latestApplied === null
      ? []
      : pending.filter((p) => compareNames(p.name, latestApplied) < 0).map((p) => ({ migration: p.name, after: latestApplied }));

  return { status: 'ready', createLedger, pending, entries, outOfOrder };
}

/** One line per refusal, for a log or a terminal. */
export function describeRefusals(refusals: readonly Refusal[]): string[] {
  return refusals.map((r) => `${r.kind}: ${r.detail}`);
}
