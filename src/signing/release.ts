/*
 * The release signing configuration (ADR 1064, P3-M1b). Pure. Nothing here is a
 * credential and nothing is stored in the repository: the identity (a
 * certificate's name or its SHA-1) and the Team ID come from the environment of
 * whoever signs, the private key stays in a keychain on their machine, and there
 * is no variable that accepts key material or a password. A value that would
 * make an engineering signature pass for a release (`-`, an empty name) is
 * refused.
 */

export const ENV = {
  identity: 'RENASKI_SIGN_IDENTITY',
  teamId: 'RENASKI_SIGN_TEAM_ID',
  keychain: 'RENASKI_SIGN_KEYCHAIN',
  timestampUrl: 'RENASKI_SIGN_TIMESTAMP_URL',
} as const;

/** Variables that would carry key material or a password: not accepted, and their presence is an error, so a secret is never half-supported. */
const FORBIDDEN_ENV = /^RENASKI_SIGN_(?:PASSWORD|PASSPHRASE|P12|PFX|CERT(?:IFICATE)?|KEY|PRIVATE_KEY)(?:_.*)?$/;

export const DEFAULT_TIMESTAMP_URL = 'http://timestamp.apple.com/ts01';
const TIMESTAMP_HOST = 'timestamp.apple.com';

export interface ReleaseConfig {
  identity: string;
  teamId: string;
  keychain?: string;
  timestampUrl: string;
}

export interface ConfigResult {
  config?: ReleaseConfig;
  problems: string[];
}

const TEAM = /^[A-Z0-9]{10}$/;
const SHA1 = /^[0-9A-Fa-f]{40}$/;

export function readReleaseConfig(env: Readonly<Record<string, string | undefined>>): ConfigResult {
  const problems: string[] = [];
  for (const name of Object.keys(env)) if (FORBIDDEN_ENV.test(name)) problems.push(`${name} is set: key material and passwords are never passed to the build; the certificate stays in a keychain`);
  const identity = env[ENV.identity]?.trim() ?? '';
  const teamId = env[ENV.teamId]?.trim() ?? '';
  const keychain = env[ENV.keychain]?.trim() || undefined;
  const timestampUrl = env[ENV.timestampUrl]?.trim() || DEFAULT_TIMESTAMP_URL;

  if (identity === '') problems.push(`${ENV.identity} is not set (a Developer ID Application certificate's name, or its SHA-1)`);
  else if (identity === '-') problems.push(`${ENV.identity} is "-": that is an ad hoc signature, not a release`);
  else if (!SHA1.test(identity) && !identity.startsWith('Developer ID Application: ')) problems.push(`${ENV.identity} is neither a "Developer ID Application: …" name nor a SHA-1`);
  if (teamId === '') problems.push(`${ENV.teamId} is not set`);
  else if (!TEAM.test(teamId)) problems.push(`${ENV.teamId} is not ten capital letters or digits`);
  if (identity.startsWith('Developer ID Application: ') && TEAM.test(teamId) && !identity.endsWith(`(${teamId})`)) problems.push(`the certificate name does not end with the Team ID (${teamId})`);
  if (keychain !== undefined && (!keychain.startsWith('/') || !/\.keychain(?:-db)?$/.test(keychain))) problems.push(`${ENV.keychain} must be an absolute path to a .keychain-db file`);
  try {
    const u = new URL(timestampUrl);
    if (u.hostname !== TIMESTAMP_HOST || (u.protocol !== 'http:' && u.protocol !== 'https:')) problems.push(`${ENV.timestampUrl} must be on ${TIMESTAMP_HOST}`);
  } catch {
    problems.push(`${ENV.timestampUrl} is not a URL`);
  }
  return problems.length > 0 ? { problems } : { config: { identity, teamId, ...(keychain && { keychain }), timestampUrl }, problems };
}

/** What a log may print of the identity: never the person's name. */
export function maskIdentity(identity: string): string {
  if (SHA1.test(identity)) return `${identity.slice(0, 6)}…`;
  const team = /\(([A-Z0-9]{10})\)$/.exec(identity)?.[1];
  return team ? `Developer ID Application: … (${team})` : '…';
}
