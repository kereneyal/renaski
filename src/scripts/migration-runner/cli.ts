// The app's own start path as a process of its own, for `npm run drill:migrations` only
// (ADR 1067, 1071): the drill starts it to kill it mid-migration and to race it against
// itself. It calls `migrate-start.ts:applyServerSchema`, the function `init.ts` calls at a
// server start, so the drill proves what the app does, not a copy of it.
//
//   DATABASE_URL=… tsx src/scripts/migration-runner/cli.ts --dir <migrations folder>
//
// Prints one JSON line: {"ok":true,"applied":[…]} or {"ok":false,"kind":…,"message":…} (names and codes only).
// Exit 0 when it applied or had nothing to apply, 1 otherwise.
import { applyServerSchema, reportOf } from '../../migrate-start';
import type { MigrateReport } from '../../local/desktop-migrate-policy';

/** The detail the drill compares: the migration and the code, or the refused list. */
function describe(report: MigrateReport): string {
  if (report.ok) return '';
  switch (report.kind) {
    case 'refused':
      return report.refusals.map((r) => `${r.kind}:${r.migration ?? ''}`).join(' ');
    case 'failed':
      return `${report.migration} ${report.code}`;
    case 'error':
      return report.code;
    default:
      return report.kind;
  }
}

async function main(): Promise<number> {
  const at = process.argv.indexOf('--dir');
  const dir = at >= 0 ? process.argv[at + 1] : undefined;
  const url = process.env.DATABASE_URL;
  if (!dir || !url) {
    process.stderr.write('Usage: DATABASE_URL=… tsx src/scripts/migration-runner/cli.ts --dir <migrations folder>\n');
    return 2;
  }
  try {
    const result = await applyServerSchema({ databaseUrl: url, migrationsDir: dir });
    process.stdout.write(`${JSON.stringify({ ok: true, applied: result.applied })}\n`);
    return 0;
  } catch (err) {
    const report = reportOf(err);
    process.stdout.write(`${JSON.stringify({ ok: false, kind: report.ok ? 'ok' : report.kind, message: describe(report) })}\n`);
    return 1;
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
