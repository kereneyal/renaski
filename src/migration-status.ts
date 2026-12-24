import { readdirSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './app-root';
import { prisma } from './db';
import { judgeMigrations, type UpgradeState } from './local/upgrade-guard';

/*
 * The database's migration state for the About & Updates screen: the
 * migrations this install carries against the rows `_prisma_migrations`
 * holds, judged by the same rule the desktop launcher's guard uses
 * (local/upgrade-guard.ts). Reads only — nothing is applied here; the
 * migration runner applies at the next start (ADR 1071). Null when either
 * side cannot be read: the page says Unknown.
 */

interface Row {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

export async function readMigrationState(): Promise<UpgradeState | null> {
  try {
    const carried = readdirSync(path.join(APP_ROOT, 'prisma', 'migrations'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    const rows = await prisma.$queryRawUnsafe<Row[]>('SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations');
    return judgeMigrations(
      carried,
      rows.map((r) => ({ name: r.migration_name, finished: r.finished_at !== null, rolledBack: r.rolled_back_at !== null })),
    );
  } catch {
    return null;
  }
}
