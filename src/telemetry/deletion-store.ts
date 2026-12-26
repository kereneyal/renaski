import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from '../secrets/vault';

/**
 * Secure persistence for high-entropy telemetry deletion capability tokens
 * in the OS keychain / encrypted secret store (ADR 1075).
 * Tokens never live in Postgres `app_settings` or logs.
 */

export async function saveDeletionToken(
  telemetryInstallId: string,
  deletionToken: string,
): Promise<void> {
  await updateSecretJson(SECRET_ACCOUNTS.telemetryDeletionTokens, (current) => ({
    ...current,
    [telemetryInstallId]: deletionToken,
  }));
}

export async function getDeletionToken(telemetryInstallId: string): Promise<string | null> {
  const raw = await readSecretJson(SECRET_ACCOUNTS.telemetryDeletionTokens);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const val = (raw as Record<string, unknown>)[telemetryInstallId];
  return typeof val === 'string' && val.length > 0 ? val : null;
}

export async function deleteDeletionToken(telemetryInstallId: string): Promise<void> {
  await updateSecretJson(SECRET_ACCOUNTS.telemetryDeletionTokens, (current) => {
    const next = { ...current };
    delete next[telemetryInstallId];
    return next;
  });
}
