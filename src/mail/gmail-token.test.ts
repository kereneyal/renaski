import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beginGmailOAuth } from './gmail-oauth';
import { exchangeGmailAuthorizationCode, refreshGmailAccessToken } from './gmail-token';

test('exchanges a Gmail code with PKCE and the local desktop client credential', async () => {
  const { attempt } = beginGmailOAuth('desktop-client', 'desktop-secret', 'http://127.0.0.1:4748/settings/gmail/callback');
  let body = '';
  const refresh = await exchangeGmailAuthorizationCode(attempt, 'authorization-code', async (_url, init) => {
    body = String(init.body);
    return { ok: true, json: async () => ({ access_token: 'ignored', refresh_token: 'refresh-token' }) };
  });
  assert.equal(refresh, 'refresh-token');
  assert.match(body, /code_verifier=/);
  assert.match(body, /client_secret=desktop-secret/);
});

test('refreshes a short-lived Gmail access token with the local desktop client credential', async () => {
  let body = '';
  const access = await refreshGmailAccessToken('desktop-client', 'desktop-secret', 'refresh-token', async (_url, init) => {
    body = String(init.body);
    return { ok: true, json: async () => ({ access_token: 'short-lived', expires_in: 3600 }) };
  });
  assert.equal(access, 'short-lived');
  assert.match(body, /grant_type=refresh_token/);
  assert.match(body, /client_secret=desktop-secret/);
});
