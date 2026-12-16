import { prisma } from '../db';
import { logger } from '../logger';
import { recordEvent } from '../audit/store';
import { parseAiKeys } from '../ai-keys';
import { parseSourceKeys } from '../source-keys';
import { SETTINGS_ID } from '../settings';
import { SECRET_ACCOUNTS, updateSecretJson } from './vault';

/**
 * ADR 1002, at every worker boot: credentials an older version left in
 * app_settings move to the secret store and the columns are cleared. A key
 * already in the store wins — it was written later. Logs counts, never values.
 */
export async function moveSecretsOutOfDatabase(): Promise<{ aiKeys: number; sourceKeys: number }> {
  const row = await prisma.appSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { aiKeys: true, sourceKeys: true },
  });
  if (!row || (row.aiKeys === null && row.sourceKeys === null)) return { aiKeys: 0, sourceKeys: 0 };

  const ai = parseAiKeys(row.aiKeys);
  const sources = parseSourceKeys(row.sourceKeys);
  if (Object.keys(ai).length > 0) await updateSecretJson(SECRET_ACCOUNTS.aiKeys, (held) => ({ ...ai, ...held }));
  if (Object.keys(sources).length > 0) {
    await updateSecretJson(SECRET_ACCOUNTS.sourceKeys, (held) => {
      const merged: Record<string, unknown> = { ...held };
      for (const [source, fields] of Object.entries(sources)) {
        const kept = held[source] && typeof held[source] === 'object' ? (held[source] as Record<string, unknown>) : {};
        merged[source] = { ...fields, ...kept };
      }
      return merged;
    });
  }
  // Cleared only after the store took them: a failed write above throws, and
  // the next boot tries again with the database still holding the keys.
  await prisma.$executeRaw`UPDATE app_settings SET "aiKeys" = NULL, "sourceKeys" = NULL WHERE id = ${SETTINGS_ID}`;
  const moved = { aiKeys: Object.keys(ai).length, sourceKeys: Object.keys(sources).length };
  logger.info(moved, 'init: credentials moved from the database to the secret store');
  await recordEvent({ actor: 'system', action: 'secrets.moved', details: { ai: moved.aiKeys, sources: moved.sourceKeys } });
  return moved;
}
