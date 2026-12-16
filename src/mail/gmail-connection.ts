import { z } from 'zod';
import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from '../secrets/vault';

/*
 * The OAuth credential is intentionally isolated from settings and database
 * rows. A later HTTP callback may store it here, but this module neither
 * opens a browser nor contacts Google.
 */

const GmailCredentialSchema = z.object({
  provider: z.literal('gmail'),
  refreshToken: z.string().min(1).max(4096),
  clientId: z.string().min(1).max(512),
  connectedAt: z.string().datetime(),
}).strict();

const GmailOAuthClientSchema = z.object({
  clientSecret: z.string().min(1).max(4_096),
}).strict();

export type GmailCredential = z.infer<typeof GmailCredentialSchema>;

/** A settings page can safely render this without exposing any credential. */
export interface GmailConnectionStatus {
  connected: boolean;
  connectedAt: Date | null;
}

export async function getGmailCredential(): Promise<GmailCredential | null> {
  const parsed = GmailCredentialSchema.safeParse(await readSecretJson(SECRET_ACCOUNTS.mailboxCredentials));
  return parsed.success ? parsed.data : null;
}

export async function gmailConnectionStatus(): Promise<GmailConnectionStatus> {
  const credential = await getGmailCredential();
  const connectedAt = credential ? new Date(credential.connectedAt) : null;
  return { connected: credential !== null && connectedAt !== null && !Number.isNaN(connectedAt.getTime()), connectedAt };
}

/** The desktop client's exchange credential stays in the local Keychain. */
export async function getGmailClientSecret(): Promise<string | null> {
  const parsed = GmailOAuthClientSchema.safeParse(await readSecretJson(SECRET_ACCOUNTS.gmailOAuthClient));
  return parsed.success ? parsed.data.clientSecret : null;
}

export async function saveGmailClientSecret(clientSecret: string): Promise<void> {
  const kept = GmailOAuthClientSchema.parse({ clientSecret: clientSecret.trim() });
  await updateSecretJson(SECRET_ACCOUNTS.gmailOAuthClient, () => kept);
}

/** Called only after a verified OAuth callback; nothing else writes this key. */
export async function saveGmailCredential(credential: GmailCredential): Promise<void> {
  const kept = GmailCredentialSchema.parse(credential);
  await updateSecretJson(SECRET_ACCOUNTS.mailboxCredentials, () => kept);
}

/** Disconnect is local: it removes the refresh token without contacting Gmail. */
export async function forgetGmailCredential(): Promise<void> {
  await updateSecretJson(SECRET_ACCOUNTS.mailboxCredentials, () => ({}));
}
