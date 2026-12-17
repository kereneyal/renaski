import type { Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { logger } from '../logger';
import { correlationId } from './correlation';
import { buildEvent, type EventAction, type EventInput } from './event';
import { TestIsolationError } from '../test-isolation';

/*
 * The only file that writes or reads the `event` table (ADR 1003). A failed
 * write is logged and swallowed: the log records what happened, it never
 * stops it from happening.
 */

type Db = Pick<Prisma.TransactionClient, 'event'>;

export async function recordEvent(input: EventInput, db: Db = prisma): Promise<void> {
  const row = buildEvent({ ...input, correlationId: input.correlationId ?? correlationId() });
  try {
    await db.event.create({ data: { ...row, details: row.details ?? undefined } });
  } catch (err) {
    // A test that reached the real audit log fails; it is not a write to log and forget.
    if (err instanceof TestIsolationError) throw err;
    logger.warn({ err, action: row.action }, 'activity log: event not written');
  }
}

export interface EventFilter {
  action?: EventAction;
  entityType?: string;
  entityId?: string;
  correlationId?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 200;

export function listEvents(filter: EventFilter = {}) {
  return prisma.event.findMany({
    where: {
      action: filter.action,
      entityType: filter.entityType,
      entityId: filter.entityId,
      correlationId: filter.correlationId,
    },
    orderBy: { id: 'desc' },
    take: filter.limit ?? DEFAULT_LIMIT,
  });
}
