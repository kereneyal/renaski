import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, useSecretStore } from '../secrets/store';
import { forgetSecretCache } from '../secrets/vault';
import { getGmailClientSecret, getGmailCredential, saveGmailClientSecret, saveGmailCredential } from './gmail-connection';
import { disconnectGmailLocally } from './gmail-disconnect';

afterEach(() => {
  useSecretStore(null);
  forgetSecretCache();
});

test('a failed import reset keeps the credential and the kept rows, so disconnect can be retried', async () => {
  useSecretStore(memoryStore());
  await saveGmailCredential({ provider: 'gmail', clientId: 'desktop-client', refreshToken: 'refresh-token-stays', connectedAt: '2026-10-24T08:00:00.000Z' });
  let keptRowsCleared = 0;
  const failingReset = async (): Promise<void> => { throw new Error('database unavailable'); };
  await assert.rejects(disconnectGmailLocally({ clearStored: async () => { keptRowsCleared += 1; return 0; }, resetImport: failingReset }));
  assert.equal(keptRowsCleared, 0);
  assert.notEqual(await getGmailCredential(), null, 'the credential is still here, so a retry has something to do');
});

test('disconnect is local, clears kept rows, and preserves OAuth client setup', async () => {
  useSecretStore(memoryStore());
  await saveGmailClientSecret('client-secret-must-stay');
  await saveGmailCredential({ provider: 'gmail', clientId: 'desktop-client', refreshToken: 'refresh-token-must-go', connectedAt: '2026-10-24T08:00:00.000Z' });
  let networkCalls = 0;
  let keptRowsCleared = 0;
  const logged: unknown[] = [];
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const originalError = console.error;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error('network must not be called'); };
  console.log = (...values: unknown[]) => { logged.push(...values); };
  console.error = (...values: unknown[]) => { logged.push(...values); };
  const clearStored = async (): Promise<number> => { keptRowsCleared += 1; return 3; };
  let importResets = 0;
  const resetImport = async (): Promise<void> => { importResets += 1; };
  try {
    await disconnectGmailLocally({ clearStored, resetImport });
    await disconnectGmailLocally({ clearStored, resetImport });
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    console.error = originalError;
  }

  assert.equal(networkCalls, 0);
  assert.deepEqual(logged, []);
  assert.equal(keptRowsCleared, 2);
  assert.equal(importResets, 2);
  assert.equal(await getGmailCredential(), null);
  assert.equal(await getGmailClientSecret(), 'client-secret-must-stay');
});
