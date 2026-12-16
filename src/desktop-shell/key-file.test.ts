import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { profileKey, type KeyProtector } from './key-file';

/** Stands in for Windows: reversible, and bound to one "account". Not protection, only its shape. */
function fake(account: number, over: Partial<KeyProtector> = {}): KeyProtector {
  return {
    available: () => Promise.resolve(true),
    protect: (text) => Promise.resolve(Buffer.from([account, ...Buffer.from(text).map((b) => b ^ 0x5a)])),
    unprotect: (wrapped) => (wrapped[0] === account ? Promise.resolve({ text: Buffer.from(wrapped.subarray(1).map((b) => b ^ 0x5a)).toString(), rewrap: false }) : Promise.reject(new Error('other account'))),
    ...over,
  };
}

function profile(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-keyfile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const keyFile = (dir: string): string => path.join(dir, 'secret-key.json');

test('a new profile gets one key, kept wrapped, and the same key comes back; two profiles never share one', async (t) => {
  const a = profile(t);
  const key = await profileKey(a, fake(1));
  const text = fs.readFileSync(keyFile(a), 'utf8');
  assert.ok(!text.includes(key.toString('base64')) && !text.includes(key.toString('hex')));
  assert.deepEqual(await profileKey(a, fake(1)), key);
  assert.notDeepEqual(await profileKey(profile(t), fake(1)), key);
  assert.deepEqual(fs.readdirSync(a), ['secret-key.json']);
});

test('no secure storage: refused, and nothing is written', async (t) => {
  const dir = profile(t);
  await assert.rejects(profileKey(dir, fake(1, { available: () => Promise.resolve(false) })), /secure storage/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a protector that hands the key back unprotected, or cannot open its own work, is not relied on', async (t) => {
  const dir = profile(t);
  await assert.rejects(profileKey(dir, fake(1, { protect: (text) => Promise.resolve(Buffer.from(text)) })), /did not protect/);
  await assert.rejects(profileKey(dir, fake(1, { unprotect: () => Promise.resolve({ text: 'x', rewrap: false }) })), /could not give back/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('the key is missing but sealed data is there: refused, never replaced by a second key', async (t) => {
  for (const name of ['secrets.sealed.json', 'db.json', 'postgres/PG_VERSION']) {
    const dir = profile(t);
    fs.mkdirSync(path.join(dir, 'postgres'), { recursive: true });
    fs.writeFileSync(path.join(dir, name), 'x');
    await assert.rejects(profileKey(dir, fake(1)), /is missing/, name);
    assert.ok(!fs.existsSync(keyFile(dir)));
  }
});

test('another Windows account, or a damaged key file: refused and left as it was', async (t) => {
  const dir = profile(t);
  await profileKey(dir, fake(1));
  await assert.rejects(profileKey(dir, fake(2)), /Windows account that made it/);
  for (const damaged of ['', '{', '{"format":"other","wrapped":"AA=="}']) {
    fs.writeFileSync(keyFile(dir), damaged);
    await assert.rejects(profileKey(dir, fake(1)), /damaged/);
    assert.equal(fs.readFileSync(keyFile(dir), 'utf8'), damaged);
  }
});

test('when Windows asks for it the key is wrapped again, and stays the same key', async (t) => {
  const dir = profile(t);
  const key = await profileKey(dir, fake(1));
  const before = fs.readFileSync(keyFile(dir), 'utf8');
  let n = 0;
  const base = fake(1);
  const rotating = fake(1, {
    unprotect: async (w) => ({ ...(await base.unprotect(Buffer.from(w.subarray(0, w.length - (w.length % 2 === 0 ? 1 : 0))))), rewrap: n++ === 0 }),
    protect: async (text) => Buffer.concat([await base.protect(text), Buffer.from([7])]),
  });
  assert.deepEqual(await profileKey(dir, rotating), key);
  assert.notEqual(fs.readFileSync(keyFile(dir), 'utf8'), before);
});
