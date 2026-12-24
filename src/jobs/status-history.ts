import { prisma } from '../db';
import type { Prisma } from '../generated/prisma/client';

/*
 * The status history is written by a database trigger (migration
 * 20261223100000_job_status_history), so no code path can change a job's
 * status without a row. This is the one way code says a change was the
 * person's: the transaction sets renaski.status_source = 'manual', which the
 * trigger reads; everything else is recorded as the system's.
 */
export async function asPersonsChange<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('renaski.status_source', 'manual', true)`;
    return work(tx);
  });
}

/** The same mark for an array transaction: put it first, and the status writes after it are the person's. */
export function personsChangeMark() {
  return prisma.$queryRaw`SELECT set_config('renaski.status_source', 'manual', true)`;
}
