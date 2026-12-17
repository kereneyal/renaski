import { PrismaPg } from '@prisma/adapter-pg';
import { adapterSettings, type AdapterChoices } from './db-adapter';
import { PrismaClient } from './generated/prisma/client';
import { failIsolation, testDatabaseProblem, testIsolationActive } from './test-isolation';
import os from 'node:os';

/**
 * A Prisma client on one database URL (Prisma 7, ADR 1071): the query engine
 * is gone, and `pg` speaks to Postgres through the driver adapter. Every
 * client in Renaski is made here, so the pool always opens the way Prisma 6's
 * did (`db-adapter.ts`).
 */
export function newPrismaClient(databaseUrl: string, choices: AdapterChoices = {}, log: ('warn' | 'error')[] = []): PrismaClient {
  // Under test isolation, only a declared test database (src/test-isolation.ts).
  if (testIsolationActive(process.env)) {
    const problem = testDatabaseProblem(databaseUrl, process.env, process.platform, os.homedir());
    if (problem) failIsolation(problem);
  }
  const { pool, schema } = adapterSettings(databaseUrl, choices);
  return new PrismaClient({ adapter: new PrismaPg(pool, schema ? { schema } : undefined), log });
}
