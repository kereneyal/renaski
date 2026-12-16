// Prints the migrations this database has applied, as JSON, for the launcher's
// upgrade guard (ADR 1064, P1-5): names and flags only. A database with no
// `_prisma_migrations` table (a first run) prints an empty list. Reads only.
import { newPrismaClient } from '../db-client';

interface Row {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

async function main(): Promise<void> {
  // The launcher passes the address it started the database on.
  const client = newPrismaClient(process.env.DATABASE_URL ?? '');
  try {
    const rows = await client.$queryRawUnsafe<Row[]>('SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations');
    process.stdout.write(`${JSON.stringify(rows.map((r) => ({ name: r.migration_name, finished: r.finished_at !== null, rolledBack: r.rolled_back_at !== null })))}\n`);
  } catch (err) {
    // 42P01: the table does not exist yet. Anything else is not "empty".
    if (/_prisma_migrations/.test(String(err)) && /does not exist|42P01/.test(String(err))) {
      process.stdout.write('[]\n');
      return;
    }
    throw err;
  } finally {
    await client.$disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`could not read the migration history (${err instanceof Error ? err.message.split('\n').pop() : 'unknown'})\n`);
  process.exit(1);
});
