import { z } from 'zod';
import { openText, sealText } from '../secrets/seal';

/*
 * db.json: how to reach the built-in database. Written once by the launcher
 * (mode 0600), read by the launcher and by config.ts, so `npm run dev` and the
 * once-scripts find the database `npm start` or `npm run db` is running. The
 * password only guards a loopback server whose files sit in the same folder
 * (ADR 0054).
 */

export const LOCAL_DB_USER = 'applypack';
/** initdb's own database: the cluster serves Renaski alone, so nothing has to create another. */
const LOCAL_DB_NAME = 'postgres';
/** 5432 is where a Postgres already on the machine answers, 5433 is compose's publish. */
export const PREFERRED_PORT = 5434;

const DbStateSchema = z.object({
  port: z.number().int().min(1).max(65_535),
  user: z.string().min(1),
  password: z.string().min(16),
});

export type DbState = z.infer<typeof DbStateSchema>;

export function parseDbState(text: string): DbState | null {
  try {
    // A sealed password is not a password: read as one, it would only fail later and say less.
    if (isSealedDbState(text)) return null;
    const parsed = DbStateSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const SEALED_DB_FORMAT = 'renaski-sealed-db/1';
const DB_PASSWORD_PURPOSE = 'database-password';

/** Whether db.json is one a Windows desktop profile wrote: its password is sealed. */
export function isSealedDbState(text: string): boolean {
  try {
    return (JSON.parse(text) as { format?: unknown } | null)?.format === SEALED_DB_FORMAT;
  } catch {
    return false;
  }
}

/** db.json as a Windows desktop profile keeps it: the port and user as they are, the password sealed. */
export function sealDbState(state: DbState, key: Buffer): string {
  return JSON.stringify({ format: SEALED_DB_FORMAT, ...state, password: sealText(key, DB_PASSWORD_PURPOSE, state.password) }, null, 2);
}

/** The state a sealed db.json holds. Throws (`seal.ts:SealError`) when the key does not open it; null when it is not one. */
export function openDbState(text: string, key: Buffer): DbState | null {
  if (!isSealedDbState(text)) return null;
  const raw = JSON.parse(text) as { password?: unknown };
  if (typeof raw.password !== 'string') return null;
  const parsed = DbStateSchema.safeParse({ ...raw, password: openText(key, DB_PASSWORD_PURPOSE, raw.password) });
  return parsed.success ? parsed.data : null;
}

export function databaseUrl(state: DbState): string {
  const user = encodeURIComponent(state.user);
  const password = encodeURIComponent(state.password);
  return `postgresql://${user}:${password}@127.0.0.1:${state.port}/${LOCAL_DB_NAME}`;
}

/** DATABASE_URL wins; without one, the built-in database's, if it was ever created. */
export function resolveDatabaseUrl(fromEnv: string | undefined, stateText: string | null): string | undefined {
  if (fromEnv?.trim()) return fromEnv;
  const state = stateText === null ? null : parseDbState(stateText);
  return state ? databaseUrl(state) : undefined;
}
