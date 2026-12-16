// How a start brings the schema up to date (ADR 1071, building on ADR 1067 and 1068). One tool, the migration
// runner, on every path: the desktop worker only checks (the launcher applied the migrations over a checked copy),
// every other start applies. `init.ts:applySchema` is the one caller at a start; the migration drill drives
// `applyServerSchema` itself, from a folder of its own, so the path it proves is the path the app takes.
//
// This module loads the runner (and `pg`) only when it is called, and reads no application state: the address and the
// folder come in as arguments. It never runs the Prisma CLI, `db push` or the schema engine.
import { logger } from './logger';
import { scrubSecrets, serverStopMessage, type MigrateReport } from './local/desktop-migrate-policy';

type Runner = typeof import('./scripts/migration-runner/runner');
const loadRunner = (): Runner => require('./scripts/migration-runner/runner') as Runner;

export interface ApplyOptions {
  databaseUrl: string;
  migrationsDir: string;
  /** For a test or a drill; the runner's own ten seconds otherwise. */
  lockTimeoutMs?: number;
}

/** The start stopped on the migrations. Carries the report (names and codes only), never the address. */
export class MigrationStopError extends Error {
  constructor(readonly report: MigrateReport) {
    super(serverStopMessage(report) ?? 'init: the migrations could not be applied');
    this.name = 'MigrationStopError';
  }
}

/** The report the runner's outcome becomes: names and codes only. */
export function reportOf(err: unknown): MigrateReport {
  const { MigrationFailedError, MigrationRefusedError, LockTimeoutError } = loadRunner();
  if (err instanceof MigrationRefusedError) return { ok: false, kind: 'refused', refusals: err.refusals.map((r) => ({ kind: r.kind, migration: r.migration })) };
  if (err instanceof MigrationFailedError) return { ok: false, kind: 'failed', migration: err.migration, code: err.databaseErrorCode };
  if (err instanceof LockTimeoutError) return { ok: false, kind: 'lock-timeout' };
  const code = (err as { code?: unknown }).code;
  return { ok: false, kind: 'error', code: typeof code === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(code) ? code : 'unexpected' };
}

/**
 * Every start outside desktop mode: apply what is pending, or stop. The policy is `SERVER_POLICY`
 * (desktop-migrate-policy.ts): no copy is required here, each migration file is one transaction, and a failure or a kill
 * stops the start before anything else runs.
 * Throws an Error whose text is `serverStopMessage` (no address, no password, no row).
 */
export async function applyServerSchema(options: ApplyOptions): Promise<{ applied: string[] }> {
  const { runMigrations } = loadRunner();
  try {
    const result = await runMigrations({
      databaseUrl: options.databaseUrl,
      migrationsDir: options.migrationsDir,
      lockTimeoutMs: options.lockTimeoutMs,
      beforeApply: ({ pending, ledger }) => {
        if (pending.length > 0) {
          logger.info(
            { pending: pending.length, first: pending[0], history: ledger.length },
            'init: applying migrations with the runner; each file is one transaction; no copy is made here (npm start keeps its daily one, Docker and hand installs back up themselves)',
          );
        }
      },
    });
    logger.info({ applied: result.applied.length }, 'init: schema up to date (migration runner)');
    return { applied: result.applied };
  } catch (err) {
    // The cause stays in the log, scrubbed; the thrown error carries the report alone.
    logger.error({ detail: scrubSecrets(err instanceof Error ? err.message : String(err), options.databaseUrl).slice(0, 600) }, 'init: migrations stopped the start');
    throw new MigrationStopError(reportOf(err));
  }
}

/** Desktop: the runner's plan, read only. Anything left to apply or refused stops the boot. */
export async function checkDesktopSchema(options: ApplyOptions): Promise<void> {
  const { checkMigrations } = loadRunner();
  let plan: Awaited<ReturnType<Runner['checkMigrations']>>;
  try {
    plan = await checkMigrations({ databaseUrl: options.databaseUrl, migrationsDir: options.migrationsDir });
  } catch (err) {
    throw new Error(`init: the schema could not be checked (${scrubSecrets(err instanceof Error ? err.message : String(err), options.databaseUrl)})`);
  }
  if (plan.status === 'refused') {
    throw new Error(`init: the database's history does not match this version (${[...new Set(plan.refusals.map((r: { kind: string }) => r.kind))].join(', ')}); nothing was changed`);
  }
  if (plan.pending.length > 0) {
    throw new Error(`init: ${plan.pending.length} migration(s) not applied; the launcher applies them before the worker starts, so nothing was changed`);
  }
  logger.info({ migrations: plan.entries.length }, 'init: schema up to date (desktop, checked by the migration runner)');
}
