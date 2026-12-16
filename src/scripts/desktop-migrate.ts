// Brings a desktop install's database up to date with the migration runner
// (ADR 1068), in place of `prisma migrate deploy`. Run by the launcher alone,
// forked, after its upgrade guard and its checked copy, before the worker or
// the dashboard start; refused in every other mode, so nothing but the desktop
// path ever migrates with the runner.
//
//   node dist/scripts/desktop-migrate.js [--snapshot <file>]
//   RENASKI_EXPECTED_PENDING='["2026…_name", …]'   the guard's expectation
//
// Prints one JSON line (`desktop-migrate-policy.ts:MigrateReport`): names and
// codes only, never the address, a password or an error's text. Exit 0 when
// up to date, 1 otherwise.
import '../env-load';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from '../app-root';
import { desktopMode } from '../local/desktop-mode';
import { underLauncher } from '../local/child';
import { writeRefusal, type MigrateReport, type SnapshotFact } from '../local/desktop-migrate-policy';
import { LockTimeoutError, MigrationFailedError, MigrationRefusedError, runMigrations } from './migration-runner/runner';
import { isIgnoredTable } from './migration-runner/plan';

class NotAllowedError extends Error {
  constructor(readonly reason: NonNullable<ReturnType<typeof writeRefusal>>) {
    super(reason);
  }
}

const CODE = /^[A-Za-z0-9_-]{1,40}$/;

function snapshotFact(file: string | undefined): SnapshotFact | null {
  if (!file) return null;
  try {
    const stat = fs.statSync(file);
    return { path: file, size: stat.isFile() ? stat.size : null, modifiedAt: stat.mtime };
  } catch {
    return { path: file, size: null, modifiedAt: null };
  }
}

function expected(): string[] | null {
  try {
    const value = JSON.parse(process.env.RENASKI_EXPECTED_PENDING ?? '') as unknown;
    return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : null;
  } catch {
    return null;
  }
}

async function main(): Promise<MigrateReport> {
  if (!desktopMode(process.env) || !underLauncher()) return { ok: false, kind: 'error', code: 'not-desktop' };
  const url = process.env.DATABASE_URL;
  const want = expected();
  if (!url || !want) return { ok: false, kind: 'error', code: 'no-input' };
  const at = process.argv.indexOf('--snapshot');
  const snapshot = snapshotFact(at >= 0 ? process.argv[at + 1] : undefined);
  try {
    const result = await runMigrations({
      databaseUrl: url,
      migrationsDir: path.join(APP_ROOT, 'prisma', 'migrations'),
      beforeApply: ({ pending, ledger, otherTables }) => {
        const reason = writeRefusal({
          pending,
          expected: want,
          ledgerRows: ledger.length,
          otherTables: otherTables.filter((t) => !isIgnoredTable(t)),
          snapshot,
          now: new Date(),
        });
        if (reason) throw new NotAllowedError(reason);
      },
    });
    return { ok: true, applied: result.applied.length };
  } catch (err) {
    if (err instanceof NotAllowedError) return { ok: false, kind: 'not-allowed', reason: err.reason };
    if (err instanceof MigrationRefusedError) return { ok: false, kind: 'refused', refusals: err.refusals.map((r) => ({ kind: r.kind, migration: r.migration })) };
    if (err instanceof MigrationFailedError) return { ok: false, kind: 'failed', migration: err.migration, code: err.databaseErrorCode };
    if (err instanceof LockTimeoutError) return { ok: false, kind: 'lock-timeout' };
    const code = (err as { code?: unknown }).code;
    return { ok: false, kind: 'error', code: typeof code === 'string' && CODE.test(code) ? code : 'unexpected' };
  }
}

main().then(
  (report) => {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exit(report.ok ? 0 : 1);
  },
  () => {
    process.stdout.write(`${JSON.stringify({ ok: false, kind: 'error', code: 'unexpected' })}\n`);
    process.exit(1);
  },
);
