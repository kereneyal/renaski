import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, useSecretStore, type SecretStore } from './store';
import { forgetSecretCache, readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from './vault';

describe('secret vault', () => {
  let store: SecretStore;
  beforeEach(() => {
    store = memoryStore();
    useSecretStore(store);
    forgetSecretCache();
  });
  afterEach(() => useSecretStore(null));

  it('reads null when nothing is stored or the item is not JSON', async () => {
    assert.equal(await readSecretJson(SECRET_ACCOUNTS.aiKeys), null);
    await store.set(SECRET_ACCOUNTS.sourceKeys, 'not json');
    assert.equal(await readSecretJson(SECRET_ACCOUNTS.sourceKeys), null);
  });

  it('keeps every write when two run at once', async () => {
    await Promise.all([
      updateSecretJson(SECRET_ACCOUNTS.aiKeys, (k) => ({ ...k, anthropic_api: 'a' })),
      updateSecretJson(SECRET_ACCOUNTS.aiKeys, (k) => ({ ...k, openai_api: 'b' })),
    ]);
    assert.deepEqual(await readSecretJson(SECRET_ACCOUNTS.aiKeys), { anthropic_api: 'a', openai_api: 'b' });
  });

  it('removes the item when the last key goes', async () => {
    await updateSecretJson(SECRET_ACCOUNTS.aiKeys, () => ({ anthropic_api: 'a' }));
    await updateSecretJson(SECRET_ACCOUNTS.aiKeys, () => ({}));
    assert.equal(await store.get(SECRET_ACCOUNTS.aiKeys), undefined);
  });

  it('serves a cached read for a few seconds, then reads the store again', async () => {
    await store.set(SECRET_ACCOUNTS.aiKeys, '{"a":"1"}');
    assert.deepEqual(await readSecretJson(SECRET_ACCOUNTS.aiKeys, 1_000), { a: '1' });
    await store.set(SECRET_ACCOUNTS.aiKeys, '{"a":"2"}');
    assert.deepEqual(await readSecretJson(SECRET_ACCOUNTS.aiKeys, 2_000), { a: '1' });
    assert.deepEqual(await readSecretJson(SECRET_ACCOUNTS.aiKeys, 20_000), { a: '2' });
  });

  it('a failed write leaves the next one free to run', async () => {
    const failing: SecretStore = { ...store, set: async () => { throw new Error('locked'); } };
    useSecretStore(failing);
    await assert.rejects(updateSecretJson(SECRET_ACCOUNTS.aiKeys, () => ({ a: '1' })), /locked/);
    useSecretStore(store);
    await updateSecretJson(SECRET_ACCOUNTS.aiKeys, () => ({ a: '2' }));
    assert.deepEqual(await readSecretJson(SECRET_ACCOUNTS.aiKeys), { a: '2' });
  });
});
