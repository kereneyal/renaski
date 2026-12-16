import { prisma } from '../db';
import { fingerprint, isFingerprint } from './fingerprint';
import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from './vault';

/*
 * The alert channels' secrets — a Telegram bot token, a Discord webhook URL —
 * in the secret store (ADR 1002, backlog P0-3b). The `notification_target`
 * row keeps a fingerprint in the same column, `fp:` and the sha256 of the
 * secret, so the unique keys of ADR 0053 still tell a destination added twice
 * and nothing that reads the database can post to the channel.
 *
 * A row read through `withTargetSecrets` carries the real values again, so
 * the senders and the settings page work on it as before.
 */

interface HeldSecrets {
  botToken?: string;
  webhookUrl?: string;
}

type Secretful = { id: number; botToken: string | null; webhookUrl: string | null };

async function held(): Promise<Record<string, HeldSecrets>> {
  const value = await readSecretJson(SECRET_ACCOUNTS.notifyTargets);
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, HeldSecrets>) : {};
}

/** The rows with their secrets put back. A fingerprint whose secret is gone reads as no secret: the sender says so. */
export async function withTargetSecrets<T extends Secretful>(rows: T[]): Promise<T[]> {
  if (!rows.some((r) => isFingerprint(r.botToken) || isFingerprint(r.webhookUrl))) return rows;
  const secrets = await held();
  return rows.map((r) => {
    const s = secrets[r.id];
    const bot = s?.botToken;
    const hook = s?.webhookUrl;
    return {
      ...r,
      botToken: isFingerprint(r.botToken)
        ? (bot && fingerprint(bot) === r.botToken ? bot : null)
        : r.botToken,
      webhookUrl: isFingerprint(r.webhookUrl)
        ? (hook && fingerprint(hook) === r.webhookUrl ? hook : null)
        : r.webhookUrl,
    };
  });
}

export function storeTargetSecret(id: number, secret: HeldSecrets): Promise<void> {
  return updateSecretJson(SECRET_ACCOUNTS.notifyTargets, (all) => ({ ...all, [String(id)]: secret }));
}

export function forgetTargetSecret(id: number): Promise<void> {
  return updateSecretJson(SECRET_ACCOUNTS.notifyTargets, (all) => {
    delete all[String(id)];
    return all;
  });
}

/** Every target that still holds its secret in the database: the secret into the store, a fingerprint into the column. */
export async function moveTargetSecretsOutOfDatabase(): Promise<number> {
  const rows = await prisma.notificationTarget.findMany({ select: { id: true, botToken: true, webhookUrl: true } });
  let moved = 0;
  for (const row of rows) {
    const bot = row.botToken !== null && !isFingerprint(row.botToken) ? row.botToken : undefined;
    const hook = row.webhookUrl !== null && !isFingerprint(row.webhookUrl) ? row.webhookUrl : undefined;
    if (bot === undefined && hook === undefined) continue;
    // The store first: a failed write throws, and the column still holds the secret for the next boot.
    await storeTargetSecret(row.id, { ...(bot ? { botToken: bot } : {}), ...(hook ? { webhookUrl: hook } : {}) });
    await prisma.notificationTarget.update({
      where: { id: row.id },
      data: { ...(bot ? { botToken: fingerprint(bot) } : {}), ...(hook ? { webhookUrl: fingerprint(hook) } : {}) },
    });
    moved++;
  }
  return moved;
}
