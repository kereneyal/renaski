import { newPrismaClient } from '../db-client';
import { clearPending, clearResult, readPending, readResult, writePending, writeResult } from './restore-files';
import { isRestoreSchema, swapAction, undoneSchemaName, type PendingSwap } from './restore-plan';

/*
 * The second half of a restore (ADR 1082), made by the launcher at a start,
 * after the database is up and before the worker or the dashboard: nothing
 * else is connected, and the swap checks that it is so. Two renames in one
 * transaction: the live `public` schema is kept under its own name, the
 * restored one becomes `public`. PostgreSQL's DDL is transactional, so the
 * transaction leaves either both renames or neither (proved by
 * `npm run drill:restore-forward`, which fails and kills it between them).
 */

/** Taken inside the swap: two starts of the same folder cannot both swap. */
const SWAP_LOCK = 72707370;
const LEDGER = '_prisma_migrations';
const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

export type SwapOutcome =
  | { kind: 'none' }
  | { kind: 'swapped'; pending: PendingSwap }
  | { kind: 'finished'; pending: PendingSwap }
  | { kind: 'abandoned'; why: 'incoming-missing' | 'outgoing-taken' | 'incoming-unfinished'; pending: PendingSwap }
  | { kind: 'busy'; sessions: number };

export interface SwapOptions {
  databaseUrl: string;
  dataDir: string;
  /** The copy of the live data the launcher took just before, or null. Written into the result for the page. */
  safetyCopy: string | null;
  now?: () => Date;
  /** The drill: called between the two renames, inside the transaction. */
  between?: (backendPid: number) => Promise<void>;
}

export async function swapPending(options: SwapOptions): Promise<SwapOutcome> {
  const pending = readPending(options.dataDir);
  if (!pending) return { kind: 'none' };
  // Read again, whatever wrote it: only a restore's own names are ever renamed.
  if (!isRestoreSchema(pending.incoming) || !isRestoreSchema(pending.outgoingAs)) throw new Error('the pending restore names a schema that is not a restore’s');
  const db = newPrismaClient(options.databaseUrl, { connections: 1 });
  const now = options.now?.() ?? new Date();
  try {
    const schemas = new Set((await db.$queryRawUnsafe<{ n: string }[]>('SELECT nspname AS n FROM pg_namespace')).map((r) => r.n));
    const action = swapAction(pending, schemas);
    if (action.act === 'abandon') {
      clearPending(options.dataDir);
      return { kind: 'abandoned', why: action.why, pending };
    }
    if (action.act === 'swap') {
      const unfinished = await db.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*)::bigint AS n FROM ${quoteIdent(pending.incoming)}.${LEDGER} WHERE finished_at IS NULL AND rolled_back_at IS NULL`,
      );
      const [top] = await db.$queryRawUnsafe<{ name: string }[]>(
        `SELECT migration_name AS name FROM ${quoteIdent(pending.incoming)}.${LEDGER} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`,
      );
      if (Number(unfinished[0]?.n ?? 0) > 0 || (pending.kind === 'restore' && top?.name !== pending.finalMigration)) {
        clearPending(options.dataDir);
        return { kind: 'abandoned', why: 'incoming-unfinished', pending };
      }
      const busy = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${SWAP_LOCK})`);
        const [others] = await tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'`,
        );
        if (Number(others?.n ?? 0) > 0) return Number(others!.n);
        await tx.$executeRawUnsafe(`ALTER SCHEMA public RENAME TO ${quoteIdent(pending.outgoingAs)}`);
        if (options.between) {
          const [me] = await tx.$queryRawUnsafe<{ pid: number }[]>('SELECT pg_backend_pid() AS pid');
          await options.between(me!.pid);
        }
        await tx.$executeRawUnsafe(`ALTER SCHEMA ${quoteIdent(pending.incoming)} RENAME TO public`);
        return 0;
      });
      if (busy > 0) return { kind: 'busy', sessions: busy };
    }
    writeResult(options.dataDir, { v: 1, kind: pending.kind, keptAs: pending.outgoingAs, swappedAt: now.toISOString(), safetyCopy: options.safetyCopy, backup: pending.backup });
    clearPending(options.dataDir);
    return action.act === 'swap' ? { kind: 'swapped', pending } : { kind: 'finished', pending };
  } finally {
    await db.$disconnect().catch(() => undefined);
  }
}

/**
 * The person keeps the restored data: the schema that held the data from
 * before is dropped, and the result is cleared. Only a restore's own name.
 */
export async function keepRestored(databaseUrl: string, dataDir: string): Promise<boolean> {
  const result = readResult(dataDir);
  if (!result || !isRestoreSchema(result.keptAs)) return false;
  const db = newPrismaClient(databaseUrl, { connections: 1 });
  try {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${quoteIdent(result.keptAs)} CASCADE`);
  } finally {
    await db.$disconnect().catch(() => undefined);
  }
  clearResult(dataDir);
  return true;
}

/** The person undoes it: the data from before comes back at the next start, and the restored data is kept in turn. */
export function stageUndo(dataDir: string, finalMigration: string, now = new Date()): PendingSwap | null {
  const result = readResult(dataDir);
  if (!result || readPending(dataDir)) return null;
  const pending: PendingSwap = {
    v: 1,
    kind: 'undo',
    incoming: result.keptAs,
    outgoingAs: undoneSchemaName(now),
    finalMigration,
    stagedAt: now.toISOString(),
    backup: { ...result.backup, evidence: 'kept' },
  };
  writePending(dataDir, pending);
  return pending;
}

/** The person cancels a waiting restore: the staged schema is dropped and nothing else changes. An undo cancelled keeps both. */
export async function cancelPending(databaseUrl: string, dataDir: string): Promise<PendingSwap | null> {
  const pending = readPending(dataDir);
  if (!pending) return null;
  if (pending.kind === 'restore' && isRestoreSchema(pending.incoming)) {
    const db = newPrismaClient(databaseUrl, { connections: 1 });
    try {
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${quoteIdent(pending.incoming)} CASCADE`);
    } finally {
      await db.$disconnect().catch(() => undefined);
    }
  }
  clearPending(dataDir);
  return pending;
}
