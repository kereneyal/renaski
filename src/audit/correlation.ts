import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/*
 * The correlation ID of the request or job run in progress (ADR 1003). The
 * dashboard opens one per request, the worker one per job run; every event
 * written inside carries it, so the steps of one action read as one story.
 */

const current = new AsyncLocalStorage<string>();

function newCorrelationId(): string {
  return randomUUID();
}

/** Runs `fn` with `id` (a fresh one when none is given) as the correlation ID. */
export function withCorrelation<T>(fn: () => T, id: string = newCorrelationId()): T {
  return current.run(id, fn);
}

/** The ID in force here, or undefined outside any request or run. */
export function correlationId(): string | undefined {
  return current.getStore();
}
