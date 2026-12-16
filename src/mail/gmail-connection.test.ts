import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, useSecretStore } from '../secrets/store';
import { forgetSecretCache } from '../secrets/vault';
import { forgetGmailCredential, getGmailClientSecret, getGmailCredential, gmailConnectionStatus, saveGmailClientSecret, saveGmailCredential } from './gmail-connection';

afterEach(() => {
  useSecretStore(null);
  forgetSecretCache();
});

describe('Gmail connection credential', () => {
  it('keeps the refresh token out of the connection status', async () => {
    useSecretStore(memoryStore());
    await saveGmailCredential({ provider: 'gmail', clientId: 'desktop-client', refreshToken: 'refresh-token', connectedAt: '2026-10-24T08:00:00.000Z' });
    assert.deepEqual(await gmailConnectionStatus(), { connected: true, connectedAt: new Date('2026-10-24T08:00:00.000Z') });
    assert.equal((await getGmailCredential())?.refreshToken, 'refresh-token');
  });

  it('disconnect removes the locally held credential', async () => {
    useSecretStore(memoryStore());
    await saveGmailClientSecret('desktop-client-secret');
    await saveGmailCredential({ provider: 'gmail', clientId: 'desktop-client', refreshToken: 'refresh-token', connectedAt: '2026-10-24T08:00:00.000Z' });
    await forgetGmailCredential();
    assert.equal(await getGmailCredential(), null);
    assert.equal(await getGmailClientSecret(), 'desktop-client-secret');
    assert.deepEqual(await gmailConnectionStatus(), { connected: false, connectedAt: null });

    // Local disconnect is safe to repeat and does not disturb OAuth setup.
    await forgetGmailCredential();
    assert.equal(await getGmailCredential(), null);
    assert.equal(await getGmailClientSecret(), 'desktop-client-secret');
  });

  it('keeps the OAuth client secret in its own local vault entry', async () => {
    useSecretStore(memoryStore());
    await saveGmailClientSecret('desktop-client-secret');
    assert.equal(await getGmailClientSecret(), 'desktop-client-secret');
    assert.equal(await getGmailCredential(), null);
  });
});
