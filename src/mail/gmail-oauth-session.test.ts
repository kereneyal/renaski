import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { beginGmailOAuth } from './gmail-oauth';
import { clearGmailOAuthAttempts, rememberGmailOAuthAttempt, takeGmailOAuthAttempt } from './gmail-oauth-session';

afterEach(clearGmailOAuthAttempts);

test('an OAuth callback attempt can only be consumed once', () => {
  const { attempt } = beginGmailOAuth('client', 'client-secret', 'http://127.0.0.1:4748/settings/gmail/callback');
  rememberGmailOAuthAttempt(attempt);
  assert.equal(takeGmailOAuthAttempt(attempt.state)?.state, attempt.state);
  assert.equal(takeGmailOAuthAttempt(attempt.state), null);
});
