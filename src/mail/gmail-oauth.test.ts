import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { beginGmailOAuth, GMAIL_READONLY_SCOPE, pkceChallenge, verifyGmailOAuthReturn } from './gmail-oauth';

describe('Gmail OAuth PKCE', () => {
  it('requests only readonly Gmail access with PKCE and local callback', () => {
    const { attempt, authorizationUrl } = beginGmailOAuth('client-id', 'client-secret', 'http://127.0.0.1:4748/settings/gmail/callback', 100);
    const url = new URL(authorizationUrl);
    assert.equal(url.searchParams.get('scope'), GMAIL_READONLY_SCOPE);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('code_challenge'), pkceChallenge(attempt.verifier));
    assert.equal(url.searchParams.get('state'), attempt.state);
  });

  it('refuses a mismatched or expired callback', () => {
    const { attempt } = beginGmailOAuth('client-id', 'client-secret', 'http://127.0.0.1:4748/settings/gmail/callback', 100);
    assert.throws(() => verifyGmailOAuthReturn(attempt, 'wrong', 'code', 101), /state/);
    assert.throws(() => verifyGmailOAuthReturn(attempt, attempt.state, 'code', 100 + 10 * 60 * 1000 + 1), /expired/);
  });
});
