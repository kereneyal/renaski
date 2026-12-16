import { createHash, randomBytes } from 'node:crypto';

/*
 * OAuth plumbing only: this has no network call and holds the short-lived
 * verifier in memory. The callback route will exchange the code only after a
 * person begins the connection from the local settings page.
 */

export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const PKCE_TTL_MS = 10 * 60 * 1000;

export interface GmailOAuthAttempt {
  state: string;
  verifier: string;
  clientId: string;
  /** Kept only in memory for the one code exchange; never included in the URL. */
  clientSecret: string;
  redirectUri: string;
  createdAt: number;
}

const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

function token(bytes = 32): string {
  return encode(randomBytes(bytes));
}

export function beginGmailOAuth(clientId: string, clientSecret: string, redirectUri: string, now = Date.now()): { attempt: GmailOAuthAttempt; authorizationUrl: string } {
  const cleanClientId = clientId.trim();
  const cleanClientSecret = clientSecret.trim();
  if (cleanClientId.length === 0 || cleanClientId.length > 512) throw new Error('Gmail OAuth client id is required');
  if (cleanClientSecret.length === 0 || cleanClientSecret.length > 4_096) throw new Error('Gmail OAuth client secret is required');
  const callback = new URL(redirectUri);
  if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1') throw new Error('Gmail OAuth redirect must use local 127.0.0.1');
  const attempt: GmailOAuthAttempt = { state: token(), verifier: token(48), clientId: cleanClientId, clientSecret: cleanClientSecret, redirectUri: callback.toString(), createdAt: now };
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', attempt.clientId);
  url.searchParams.set('redirect_uri', attempt.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GMAIL_READONLY_SCOPE);
  url.searchParams.set('state', attempt.state);
  url.searchParams.set('code_challenge', pkceChallenge(attempt.verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  return { attempt, authorizationUrl: url.toString() };
}

/** The redirect query is untrusted until it matches the one-time state. */
export function verifyGmailOAuthReturn(attempt: GmailOAuthAttempt, state: string | undefined, code: string | undefined, now = Date.now()): { code: string } {
  if (now - attempt.createdAt > PKCE_TTL_MS) throw new Error('Gmail OAuth approval expired; start again');
  if (!state || state !== attempt.state) throw new Error('Gmail OAuth state did not match');
  const cleanCode = code?.trim() ?? '';
  if (cleanCode.length === 0 || cleanCode.length > 4_096) throw new Error('Gmail OAuth did not return an authorization code');
  return { code: cleanCode };
}
