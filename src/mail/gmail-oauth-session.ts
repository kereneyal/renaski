import type { GmailOAuthAttempt } from './gmail-oauth';

/** Short-lived, process-local OAuth attempts. Restarting the app safely invalidates all of them. */
const attempts = new Map<string, GmailOAuthAttempt>();

export function rememberGmailOAuthAttempt(attempt: GmailOAuthAttempt): void {
  attempts.set(attempt.state, attempt);
}

/** One callback gets one chance: consume before exchanging a code. */
export function takeGmailOAuthAttempt(state: string | undefined): GmailOAuthAttempt | null {
  if (!state) return null;
  const attempt = attempts.get(state) ?? null;
  attempts.delete(state);
  return attempt;
}

export function clearGmailOAuthAttempts(): void {
  attempts.clear();
}
