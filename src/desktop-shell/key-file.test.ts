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

const sealed = (dir: string, name: string): void => {
  fs.mkdirSync(path.join(dir, 'postgres'), { recursive: true });
  fs.writeFileSync(path.join(dir, name), 'x');
};

test('a key that does not open, with sealed data present: refused, and nothing is replaced, renamed or deleted', async (t) => {
  for (const name of ['secrets.sealed.json', 'db.json', 'postgres/PG_VERSION']) {
    const dir = profile(t);
    await profileKey(dir, fake(1));
    sealed(dir, name);
    const before = fs.readdirSync(dir).sort();
    const keyText = fs.readFileSync(keyFile(dir), 'utf8');
    // Another account, or a Local State that is gone: the message names both.
    await assert.rejects(profileKey(dir, fake(2)), (err: Error) => /another Windows account/.test(err.message) && /shell\\Local State/.test(err.message) && /Nothing was changed/.test(err.message));
    for (const damaged of ['', '{', '{"format":"other","wrapped":"AA=="}']) {
      fs.writeFileSync(keyFile(dir), damaged);
      await assert.rejects(profileKey(dir, fake(1)), /damaged/, name);
      assert.equal(fs.readFileSync(keyFile(dir), 'utf8'), damaged);
    }
    // A key that opens to something of the wrong length is no key either.
    fs.writeFileSync(keyFile(dir), JSON.stringify({ format: 'renaski-wrapped-key/1', wrapped: Buffer.from([1, ...Buffer.from('c2hvcnQ=').map((b) => b ^ 0x5a)]).toString('base64') }));
    await assert.rejects(profileKey(dir, fake(1)), /damaged/);
    fs.writeFileSync(keyFile(dir), keyText);
    assert.deepEqual(fs.readdirSync(dir).sort(), before, name);
  }
});

test('a key that does not open, and nothing sealed yet: kept aside under a dated name, and a new key made and checked', async (t) => {
  const dir = profile(t);
  await profileKey(dir, fake(1));
  const old = fs.readFileSync(keyFile(dir), 'utf8');
  const at = new Date('2026-12-17T10:20:30.456Z');
  const key = await profileKey(dir, fake(2), () => at);
  const aside = 'secret-key.json.unusable-2026-12-17T10-20-30-456Z';
  assert.deepEqual(fs.readdirSync(dir).sort(), [aside, 'secret-key.json'].sort());
  assert.equal(fs.readFileSync(path.join(dir, aside), 'utf8'), old);
  assert.deepEqual(await profileKey(dir, fake(2)), key, 'the new key opens again');
  // A damaged one the same way, and a second one at the same moment never takes the first one's name.
  fs.writeFileSync(keyFile(dir), '{');
  await profileKey(dir, fake(2), () => at);
  assert.ok(fs.existsSync(path.join(dir, `${aside}-1`)));
  assert.equal(fs.readFileSync(path.join(dir, `${aside}-1`), 'utf8'), '{');
});

test('a new key that Windows will not protect is not written, and the unusable one stays aside', async (t) => {
  const dir = profile(t);
  await profileKey(dir, fake(1));
  await assert.rejects(profileKey(dir, fake(2, { protect: (text) => Promise.resolve(Buffer.from(text)) }), () => new Date(0)), /did not protect/);
  assert.ok(!fs.existsSync(keyFile(dir)));
  assert.deepEqual(fs.readdirSync(dir), ['secret-key.json.unusable-1970-01-01T00-00-00-000Z']);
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
