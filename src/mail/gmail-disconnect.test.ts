import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, useSecretStore } from '../secrets/store';
import { forgetSecretCache } from '../secrets/vault';
import { getGmailClientSecret, getGmailCredential, saveGmailClientSecret, saveGmailCredential } from './gmail-connection';
import { disconnectGmailLocally } from './gmail-disconnect';
import { gmailReviewItems, setGmailReviewItems } from './gmail-review-session';

afterEach(() => {
  useSecretStore(null);
  forgetSecretCache();
});

test('disconnect is local, clears private review content, and preserves OAuth client setup', async () => {
  useSecretStore(memoryStore());
  await saveGmailClientSecret('client-secret-must-stay');
  await saveGmailCredential({ provider: 'gmail', clientId: 'desktop-client', refreshToken: 'refresh-token-must-go', connectedAt: '2026-10-24T08:00:00.000Z' });
  setGmailReviewItems([{
    gmailId: 'private-google-id',
    mail: { from: null, subject: 'Private subject', date: null, messageId: null, text: 'Private body', links: [] },
    review: { kind: 'other', confidence: 'low', reasons: ['no-conservative-match'] },
  }]);
  let networkCalls = 0;
  const logged: unknown[] = [];
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const originalError = console.error;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error('network must not be called'); };
  console.log = (...values: unknown[]) => { logged.push(...values); };
  console.error = (...values: unknown[]) => { logged.push(...values); };
  try {
    await disconnectGmailLocally();
    await disconnectGmailLocally();
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    console.error = originalError;
  }

  assert.equal(networkCalls, 0);
  assert.deepEqual(logged, []);
  assert.equal(await getGmailCredential(), null);
  assert.equal(await getGmailClientSecret(), 'client-secret-must-stay');
  assert.deepEqual(gmailReviewItems(), []);
});
