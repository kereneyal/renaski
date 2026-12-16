import { secretStore } from '../secrets/store';
import { keyFromRecoveryCode, newBackupKey } from './format';

/*
 * The backup key (ADR 1005) lives in the secret store beside the other
 * secrets, never in the database or a backup. It is made on the first backup.
 * Its recovery code (`npm run backup -- --show-key`) is what opens the files
 * on another machine, so the person writes it down somewhere safe.
 */

export const BACKUP_KEY_ACCOUNT = 'backup-key';

/** The key in force, or null when none was ever made here (a restore on a new machine needs the recovery code). */
export async function existingBackupKey(given = process.env.APPLYPACK_BACKUP_KEY?.trim()): Promise<Buffer | null> {
  if (given) return keyFromRecoveryCode(given);
  const held = await secretStore().get(BACKUP_KEY_ACCOUNT);
  if (!held) return null;
  const key = Buffer.from(held, 'base64');
  // Never replaced silently: every backup made so far opens with this key only.
  if (key.length !== 32) throw new Error('the backup key in the secret store is damaged; restore it from its recovery code');
  return key;
}

/** The key in force, made and stored on the first backup. */
export async function backupKey(): Promise<{ key: Buffer; created: boolean }> {
  const key = await existingBackupKey();
  if (key) return { key, created: false };
  const made = newBackupKey();
  await secretStore().set(BACKUP_KEY_ACCOUNT, made.toString('base64'));
  return { key: made, created: true };
}
