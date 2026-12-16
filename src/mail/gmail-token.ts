import { z } from 'zod';
import type { GmailOAuthAttempt } from './gmail-oauth';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TokenSchema = z.object({ refresh_token: z.string().min(1).max(4096) }).passthrough();
const AccessTokenSchema = z.object({ access_token: z.string().min(1).max(4096), expires_in: z.number().positive().finite().optional() }).passthrough();

export type FetchLike = (input: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'json'>>;

/** Exchanges a code after PKCE/state verification. No response body is logged or surfaced. */
export class GmailTokenError extends Error {
  constructor(readonly kind: 'token_rejected' | 'refresh_token_missing' | 'access_token_missing') {
    super(kind);
  }
}

export async function exchangeGmailAuthorizationCode(attempt: GmailOAuthAttempt, code: string, fetcher: FetchLike = fetch): Promise<string> {
  const body = new URLSearchParams({
    code,
    client_id: attempt.clientId,
    client_secret: attempt.clientSecret,
    redirect_uri: attempt.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: attempt.verifier,
  });
  const response = await fetcher(GOOGLE_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new GmailTokenError('token_rejected');
  const parsed = TokenSchema.safeParse(await response.json());
  if (!parsed.success) throw new GmailTokenError('refresh_token_missing');
  return parsed.data.refresh_token;
}

/** A refresh token produces a short-lived in-memory access token for one read. */
export async function refreshGmailAccessToken(clientId: string, clientSecret: string, refreshToken: string, fetcher: FetchLike = fetch): Promise<string> {
  const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
  const response = await fetcher(GOOGLE_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new GmailTokenError('token_rejected');
  const parsed = AccessTokenSchema.safeParse(await response.json());
  if (!parsed.success) throw new GmailTokenError('access_token_missing');
  return parsed.data.access_token;
}
