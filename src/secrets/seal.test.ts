import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { databaseUrl, isSealedDbState, openDbState, parseDbState, resolveDatabaseUrl, sealDbState } from '../local/db-state';
import { KeyNoReplyError, readKeyMessage, keyMessage } from './master-key';
import { SealError, newMasterKey, openText, scramVerifier, sealText } from './seal';
import { KeyUnavailableError, SecretStoreError, sealedStore } from './store';

const SECRET = 'synthetic-secret-value';

function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-seal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a sealed value opens with its key and purpose only, and any changed character stops it', () => {
  const key = newMasterKey();
  const sealed = sealText(key, 'secret:a', SECRET);
  assert.equal(openText(key, 'secret:a', sealed), SECRET);
  assert.ok(!sealed.includes(SECRET) && !sealed.includes(Buffer.from(SECRET).toString('base64url')));
  assert.notEqual(sealText(key, 'secret:a', SECRET), sealed, 'a fresh nonce every time');
  assert.throws(() => openText(newMasterKey(), 'secret:a', sealed), SealError);
  assert.throws(() => openText(key, 'secret:b', sealed), SealError);
  const [v, nonce, body] = sealed.split('.') as [string, string, string];
  const flip = (text: string): string => `${text[0] === 'A' ? 'B' : 'A'}${text.slice(1)}`;
  for (const bad of [`${v}.${flip(nonce)}.${body}`, `${v}.${nonce}.${flip(body)}`, `v2.${nonce}.${body}`, `${sealed}.x`, `${v}.${nonce}.AAAA`, '', SECRET]) {
    assert.throws(() => openText(key, 'secret:a', bad), SealError, bad);
  }
});

test('the sealed store: nothing in the clear on disk; no key, tampering, damage or an unprotected file is an error, never "no secret"', async (t) => {
  const dir = folder(t);
  const file = path.join(dir, 'secrets.sealed.json');
  const plain = path.join(dir, 'secrets.json');
  const key = newMasterKey();
  const store = sealedStore(file, () => Promise.resolve(key), plain);
  assert.equal(await store.get('ai-keys'), undefined);
  await store.set('ai-keys', SECRET);
  await store.set('source-keys', 'other');
  assert.equal(await store.get('ai-keys'), SECRET);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(SECRET));
  assert.deepEqual(fs.readdirSync(dir), ['secrets.sealed.json'], 'no temporary file is left');

  await assert.rejects(sealedStore(file, () => Promise.resolve(newMasterKey()), plain).get('ai-keys'), SecretStoreError);
  const keyless = sealedStore(file, () => Promise.reject(new Error('no key here')), plain);
  await assert.rejects(keyless.get('ai-keys'), /no key here/);
  const before = fs.readFileSync(file, 'utf8');
  await assert.rejects(keyless.set('ai-keys', 'new'), /no key here/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a write without a key changes nothing');

  // One account's value put in another's place does not open there.
  const swapped = JSON.parse(before) as { items: Record<string, string> };
  swapped.items['source-keys'] = swapped.items['ai-keys']!;
  fs.writeFileSync(file, JSON.stringify(swapped));
  await assert.rejects(store.get('source-keys'), /does not open/);

  for (const damaged of ['{', '[]', '{"ai-keys":"x"}']) {
    fs.writeFileSync(file, damaged);
    await assert.rejects(store.get('ai-keys'), /damaged/);
    await assert.rejects(store.set('ai-keys', 'x'), /damaged/);
  }
  fs.writeFileSync(file, before);
  fs.writeFileSync(plain, '{}');
  await assert.rejects(store.get('ai-keys'), /unprotected secret file/);
  await assert.rejects(store.set('ai-keys', 'x'), /unprotected secret file/);
});

test('db.json: the password is sealed; the sealed form is never read as a plain one, nor the other way round', () => {
  const key = newMasterKey();
  const state = { port: 5999, user: 'applypack', password: 'synthetic-database-password' };
  const text = sealDbState(state, key);
  assert.ok(!text.includes(state.password));
  assert.equal(isSealedDbState(text), true);
  assert.deepEqual(openDbState(text, key), state);
  assert.equal(parseDbState(text), null);
  assert.equal(resolveDatabaseUrl(undefined, text), undefined);
  assert.equal(openDbState(JSON.stringify(state), key), null);
  assert.throws(() => openDbState(text, newMasterKey()), SealError);
  assert.ok(databaseUrl(state).includes(state.password), 'the URL is for memory only');
});

// That Postgres accepts it is proven against a real server by src/scripts/sealed-drill.ts.
test('the SCRAM verifier has the form Postgres stores, and holds no password', () => {
  const salt = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64');
  const verifier = scramVerifier('pencil', salt);
  assert.match(verifier, /^SCRAM-SHA-256\$4096:W22ZaJ0SNY7soEsUEjb6gQ==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/);
  assert.ok(!verifier.includes('pencil'));
  assert.notEqual(scramVerifier('pencil'), scramVerifier('pencil'));
});

test('the key message: only a whole key of the right length is one', () => {
  const key = newMasterKey();
  assert.deepEqual(readKeyMessage(keyMessage(key)), key);
  for (const bad of [null, {}, { type: 'secret-key' }, { type: 'secret-key', key: 'AAAA' }, { type: 'shutdown', key: key.toString('base64') }]) assert.equal(readKeyMessage(bad), null);
});

test('a Windows profile whose protection key never arrives gets its own error, not a generic one', async (t) => {
  const file = path.join(folder(t), 'secrets.sealed.json');
  const store = sealedStore(file, () => Promise.reject(new Error('the Renaski app did not hand over the protection key')), path.join(path.dirname(file), 'secrets.json'));
  await assert.rejects(store.get('ai-keys'), (err: unknown) => err instanceof KeyUnavailableError && err instanceof SecretStoreError);
});

test('a launcher that never answers is reported with its diagnostic code, never a generic or a silent failure', async (t) => {
  const file = path.join(folder(t), 'secrets.sealed.json');
  const store = sealedStore(file, () => Promise.reject(new KeyNoReplyError('the Renaski launcher did not answer within 60 seconds')), path.join(path.dirname(file), 'secrets.json'));
  await assert.rejects(store.get('ai-keys'), (err: unknown) => err instanceof KeyUnavailableError && (err as KeyUnavailableError).diagnosticCode === 'KEY-NO-REPLY');
});
