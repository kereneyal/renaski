/*
 * Which changes the migration runner drill guards (CI cost policy, ADR 1022
 * addendum). The drill takes about four minutes; a pull request that touches
 * none of these paths skips it, and every push to main or a tag runs it
 * whatever changed. The list is the drill's own import closure plus what it
 * spawns or reads (the runner's CLI, the schema, the bundled PostgreSQL by
 * way of the lockfile); `migration-drill-scope.test.ts` walks the imports
 * and fails when a file the drill reaches is not covered here. Pure.
 */

/** A path the drill reaches: an exact file, or a folder when it ends in `/`. */
export const MIGRATION_DRILL_PATHS: readonly string[] = [
  // The schema, the migrations and the database infrastructure.
  'prisma/',
  'prisma.config.ts',
  'src/migrate-start.ts',
  'src/init.ts',
  'src/prisma-cli.ts',
  'src/prisma-env.ts',
  'src/db-client.ts',
  'src/db-adapter.ts',
  'src/drill-database.ts',
  'src/local/',
  'src/scripts/migration-drill.ts',
  'src/scripts/migration-runner/',
  'src/scripts/migration-state.ts',
  'src/scripts/desktop-migrate.ts',
  'src/scripts/drill-guard.ts',
  'src/scripts/pg-dump-select.ts',
  // What the drill imports on the way (config, logging, the secret seal).
  'src/config.ts',
  'src/logger.ts',
  'src/app-root.ts',
  'src/test-isolation.ts',
  'src/ai-engine.ts',
  'src/ai-tasks.ts',
  'src/ai-usage.ts',
  'src/i18n/',
  'src/secrets/',
  // Dependencies (Prisma, pg, the bundled PostgreSQL), and the job itself.
  'package.json',
  'package-lock.json',
  '.github/workflows/test.yml',
  // The pg_dump the drill compares with, built from source in the job.
  'scripts/ci-pg-dump.sh',
  // This rule and its test.
  'src/migration-drill-scope.ts',
  'src/migration-drill-scope.test.ts',
  'src/scripts/migration-drill-scope.ts',
];

/** Whether a path is one the drill guards. */
export function guardedByDrill(file: string): boolean {
  return MIGRATION_DRILL_PATHS.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));
}

/**
 * Whether the drill must run for a change. `files` null means the changed
 * files could not be read, and then it runs: unknown never skips a check.
 */
export function drillNeeded(files: readonly string[] | null): boolean {
  if (files === null) return true;
  return files.some(guardedByDrill);
}
