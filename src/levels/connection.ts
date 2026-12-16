import { z } from 'zod';
import { recordEvent } from '../audit/store';
import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from '../secrets/vault';
import { keyIsPlausible } from './model';

/*
 * The Levels.fyi key lives in the secret store only (ADR 1002, ADR 1053): never
 * in the database, a log, a backup or a page. The page learns whether one is
 * saved and when, nothing else.
 */

const StoredSchema = z.object({ apiKey: z.string().min(1).max(512), savedAt: z.string().datetime() }).strict();

export interface LevelsConnectionStatus { hasKey: boolean; savedAt: Date | null; }

async function readStored(): Promise<z.infer<typeof StoredSchema> | null> {
  const parsed = StoredSchema.safeParse(await readSecretJson(SECRET_ACCOUNTS.levelsFyiKey));
  return parsed.success ? parsed.data : null;
}

export async function levelsConnectionStatus(): Promise<LevelsConnectionStatus> {
  const stored = await readStored();
  return { hasKey: stored !== null, savedAt: stored ? new Date(stored.savedAt) : null };
}

/** For the client only. */
export async function levelsApiKey(): Promise<string | null> {
  return (await readStored())?.apiKey ?? null;
}

/** The person's own paste, on an explicit save. Returns false for a value that cannot be a key. */
export async function saveLevelsApiKey(key: string, now = new Date()): Promise<boolean> {
  const value = key.trim();
  if (!keyIsPlausible(value)) return false;
  await updateSecretJson(SECRET_ACCOUNTS.levelsFyiKey, () => ({ apiKey: value, savedAt: now.toISOString() }));
  await recordEvent({ actor: 'user', action: 'secret.set', entityType: 'levels-key', entityId: 'levels_fyi' });
  return true;
}

/** Local only: the key leaves this machine's store. Levels.fyi is not told. */
export async function forgetLevelsApiKey(): Promise<void> {
  await updateSecretJson(SECRET_ACCOUNTS.levelsFyiKey, () => ({}));
  await recordEvent({ actor: 'user', action: 'secret.removed', entityType: 'levels-key', entityId: 'levels_fyi' });
}
