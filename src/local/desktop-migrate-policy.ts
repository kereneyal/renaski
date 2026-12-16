/*
 * How an install brings its database up to date (ADR 1068, ADR 1071). Pure: the
 * launcher, `scripts/desktop-migrate.ts` and `init.ts` hand it what they read,
 * and it decides.
 *
 *   - Which tool keeps the schema: always the migration runner. Desktop mode:
 *     applied by the launcher over a checked copy, checked read-only by the
 *     worker. Every other start (`npm start`, Docker, a dev worker): the worker's
 *     `init.ts` applies with it, under the policy at `SERVER_POLICY`. Prisma's
 *     CLI is never run at a start, and there is no `db push` and no schema-engine
 *     fallback: an app without its migrations folder stops.
 *   - Whether the runner may write: only the migrations the launcher's guard
 *     (`upgrade-guard.ts:judgeMigrations`) expected, and only over a checked
 *     copy kept just before, unless the database holds nothing at all.
 *   - What the person is told when it stops: a sentence with the migration's
 *     name and the database's error code at most — never the connection
 *     address, its password, or the error's own text (it may quote a row).
 */
import type { AppliedMigration } from './upgrade-guard';

export type SchemaMethod =
  /** Desktop: the launcher applied the migrations with the runner; the worker checks, writes nothing. */
  | 'runner-check'
  /** Every other start: the worker applies with the runner, under `SERVER_POLICY`. */
  | 'runner-apply'
  /** No migrations folder, in any mode: stop. There is no `db push` and no Prisma fallback. */
  | 'refuse';

export function schemaMethod(desktop: boolean, hasMigrationsFolder: boolean): SchemaMethod {
  if (!hasMigrationsFolder) return 'refuse';
  return desktop ? 'runner-check' : 'runner-apply';
}

/**
 * What a start outside desktop mode does about a copy and about a failure (ADR 1071). Written down because it
 * assumes no data folder and no Keychain: Docker has neither, and `npm start` has a data folder the worker does not know.
 *   - A copy: none is required and none is made here. `npm start` keeps its daily copy before Postgres starts
 *     (launcher `takeSnapshot`); a Docker or hand-run install owns its backup (`pg_dump`, the volume) and the
 *     documentation says to take one before an update. The worker logs, before the first write, how many
 *     migrations it will apply before it writes the first one.
 *   - A migration file is one transaction: a failed statement or a killed process leaves none of its statements.
 *   - A failure or a kill stops the worker before anything else starts (init is the first thing it does). The
 *     ledger row stays unfinished, so the next start refuses (`failed`) until the person resolves it by hand with
 *     the Prisma CLI (`migrate resolve --rolled-back`); the runner never retries and never resolves on its own.
 *   - A database the app does not know (a ledger row for a migration this version lacks, or a changed file) is
 *     refused, which is stricter than Prisma's deploy: a downgrade stops instead of running on a newer schema.
 *   - The lock: another start waiting more than ten seconds fails with `lock-timeout`; nothing was changed.
 */
export const SERVER_POLICY = {
  requiresSnapshot: false,
  fileIsOneTransaction: true,
  failureStopsStart: true,
  resolveByHandWithCli: true,
} as const;

/** How long the launcher lets the migrations run before it stops them and the database (fail closed). */
export const MIGRATE_TIMEOUT_MS = 15 * 60_000;

/** How old the copy kept before an update may be when the runner starts writing. */
export const SNAPSHOT_MAX_AGE_MS = 60 * 60_000;

/** The migrations the app carries that the ledger has not applied (finished, not rolled back), sorted. */
export function expectedPending(carried: readonly string[], rows: readonly AppliedMigration[]): string[] {
  const applied = new Set(rows.filter((r) => r.finished && !r.rolledBack).map((r) => r.name));
  return [...new Set(carried)].filter((name) => !applied.has(name)).sort();
}

/** Whether the launcher keeps a checked copy before the runner may write: something to apply over a database that has a history. */
export function needsSnapshot(pending: readonly string[], rows: readonly AppliedMigration[]): boolean {
  return pending.length > 0 && rows.length > 0;
}

export interface SnapshotFact {
  path: string;
  /** null when the file does not exist. */
  size: number | null;
  modifiedAt: Date | null;
}

export interface WriteCheck {
  /** What the runner's plan would apply. */
  pending: readonly string[];
  /** What the launcher's guard expected it to apply. */
  expected: readonly string[];
  ledgerRows: number;
  /** The schema's other tables, PostGIS's and the ledger left out. */
  otherTables: readonly string[];
  snapshot: SnapshotFact | null;
  now: Date;
}

export type WriteRefusal = 'plan-differs' | 'no-snapshot' | 'snapshot-missing' | 'snapshot-stale';

/** Null when the runner may write; otherwise why not. Nothing to apply always may (it writes nothing). */
export function writeRefusal(check: WriteCheck): WriteRefusal | null {
  if (check.pending.length === 0) return null;
  const a = [...check.pending].sort();
  const b = [...check.expected].sort();
  if (a.length !== b.length || a.some((name, i) => name !== b[i])) return 'plan-differs';
  // A database that holds nothing: a first run. There is nothing a copy would keep.
  if (check.ledgerRows === 0 && check.otherTables.length === 0) return null;
  if (!check.snapshot) return 'no-snapshot';
  if (check.snapshot.size === null || check.snapshot.size <= 0 || check.snapshot.modifiedAt === null) return 'snapshot-missing';
  const age = check.now.getTime() - check.snapshot.modifiedAt.getTime();
  if (age < 0 || age > SNAPSHOT_MAX_AGE_MS) return 'snapshot-stale';
  return null;
}

/** The one line `desktop-migrate.js` prints for the launcher. */
export type MigrateReport =
  | { ok: true; applied: number }
  | { ok: false; kind: 'refused'; refusals: { kind: string; migration?: string }[] }
  | { ok: false; kind: 'not-allowed'; reason: WriteRefusal }
  | { ok: false; kind: 'failed'; migration: string; code: string }
  | { ok: false; kind: 'lock-timeout' }
  | { ok: false; kind: 'error'; code: string };

/** Reads the script's last line; anything else is an error report. */
export function parseMigrateReport(stdout: string): MigrateReport {
  const line = stdout.trim().split('\n').filter(Boolean).pop() ?? '';
  try {
    const value = JSON.parse(line) as MigrateReport;
    if (value && typeof value === 'object' && typeof value.ok === 'boolean') return value;
  } catch {
    // fall through
  }
  return { ok: false, kind: 'error', code: 'no-report' };
}

const SAFE = /^[A-Za-z0-9_.-]{1,120}$/;
const safe = (text: string | undefined): string => (text && SAFE.test(text) ? text : 'unnamed');

/** What the person reads when the update did not run, or did not finish. Null when it ran. Never an address or an error's text. */
export function migrateStopMessage(report: MigrateReport, snapshot: string | null): string | null {
  if (report.ok) return null;
  const copy = snapshot ? ` A checked copy of your data from just before is kept: ${snapshot}.` : '';
  switch (report.kind) {
    case 'refused': {
      const kinds = [...new Set(report.refusals.map((r) => safe(r.kind)))].join(', ');
      return `Renaski did not update your data: its history does not match this version (${kinds}). Nothing was changed.${copy}`;
    }
    case 'not-allowed':
      return `Renaski did not update your data: the update it found was not the one it checked before starting (${report.reason}). Nothing was changed.${copy}`;
    case 'failed':
      return `Renaski could not finish updating your data: the step ${safe(report.migration)} failed (database error ${safe(report.code)}). That step was undone and no later one was applied; the next start will not build on it.${copy}`;
    case 'lock-timeout':
      return `Renaski did not update your data: another update of the same database was still running. Nothing was changed.${copy}`;
    case 'error':
      return `Renaski could not update your data (${safe(report.code)}). Nothing more was applied.${copy}`;
  }
}

/** A message from the database or the driver with the connection's secrets taken out, for a log line. */
export function scrubSecrets(text: string, databaseUrl: string): string {
  let out = text;
  try {
    const url = new URL(databaseUrl);
    const secrets = [databaseUrl, url.password, decodeURIComponent(url.password)].filter((s) => s.length >= 4);
    for (const secret of secrets) out = out.split(secret).join('***');
  } catch {
    out = out.split(databaseUrl).join('***');
  }
  return out.replace(/postgres(?:ql)?:\/\/[^\s'"]+/g, 'postgresql://***');
}

/** What a start outside desktop mode says when the runner stopped it. Names and codes only, never an address or an error's text. */
export function serverStopMessage(report: MigrateReport): string | null {
  if (report.ok) return null;
  switch (report.kind) {
    case 'refused': {
      const kinds = [...new Set(report.refusals.map((r) => safe(r.kind)))].join(', ');
      return `init: the database's migration history does not match this version (${kinds}); nothing was changed. A failed migration is resolved by hand with \`prisma migrate resolve --rolled-back <name>\` (a manual command); a newer database needs the newer version.`;
    }
    case 'not-allowed':
      return `init: the migrations were not applied (${report.reason}); nothing was changed`;
    case 'failed':
      return `init: the migration ${safe(report.migration)} failed (database error ${safe(report.code)}); it was undone as a whole and no later one was applied. Fix the cause, then resolve it by hand with \`prisma migrate resolve --rolled-back ${safe(report.migration)}\` and start again`;
    case 'lock-timeout':
      return 'init: another start was still migrating this database; nothing was changed';
    case 'error':
      return `init: the migrations could not be applied (${safe(report.code)}); nothing more was applied`;
  }
}
