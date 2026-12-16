import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { keychainServiceFor } from '../local/desktop-mode';
import { fileStore, keychainItemValue, KEYCHAIN_LINE_MAX, keychainPartSize, keychainStore, keychainWriteLine, memoryStore, secretFilePath, secretStoreKindFor, type Exec } from './store';

// `security -i` cuts a command line at about 4 KB (measured on macOS 26).
const SECURITY_LINE_BUFFER = 4_096;

function fakeSecurity(items = new Map<string, string>()) {
  const calls: { args: readonly string[]; input?: string }[] = [];
  const exec: Exec = async (file, args, input) => {
    assert.equal(file, '/usr/bin/security');
    calls.push({ args, input });
    if (args[0] === 'find-generic-password') {
      const value = items.get(args[4] ?? '');
      if (value === undefined) return { code: 44, stdout: '' };
      // `security … -w` prints a password verbatim only when it is plain 7-bit
      // ASCII; any other byte makes it print the password as a hex string.
      const asciiSafe = /^[\x20-\x7e]*$/.test(value);
      return { code: 0, stdout: `${asciiSafe ? value : Buffer.from(value, 'utf8').toString('hex')}\n` };
    }
    if (args[0] === 'delete-generic-password') return { code: items.delete(args[4] ?? '') ? 0 : 44, stdout: '' };
    if (args[0] === '-i') {
      assert.ok(Buffer.byteLength(input ?? '') <= SECURITY_LINE_BUFFER, 'a line security -i would cut');
      const m = /^add-generic-password -U -s (\S+) -a (\S+) -X ([0-9a-f]+)\n$/.exec(input ?? '');
      assert.ok(m, `unexpected interactive command: ${input}`);
      items.set(m[2] ?? '', Buffer.from(m[3] ?? '', 'hex').toString('utf8'));
      return { code: 0, stdout: '' };
    }
    return { code: 1, stdout: '' };
  };
  return { exec, calls, items };
}

describe('keychainStore', () => {
  it('ADR 1064 P1-1: a desktop profile reads and writes its own Keychain service and never the legacy one', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec, keychainServiceFor({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'development' }));
    await store.set('ai-keys', '{"synthetic":true}');
    await store.get('ai-keys');
    const services = fake.calls.map((c) => (c.args[0] === '-i' ? /-s (\S+)/.exec(c.input ?? '')?.[1] : c.args[c.args.indexOf('-s') + 1]));
    assert.ok(services.length > 0);
    assert.ok(services.every((s) => s === 'Renaski-Desktop-Dev'), JSON.stringify(services));
  });

  it('writes through stdin, hex-encoded, so the secret is never an argument', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    await store.set('ai-keys', '{"anthropic_api":"sk-ant-\'"$(rm -rf /)"}');
    const write = fake.calls.find((call) => call.args[0] === '-i')!;
    assert.deepEqual(write.args, ['-i']);
    assert.ok(!write.input!.includes('sk-ant'));
    assert.equal(await store.get('ai-keys'), '{"anthropic_api":"sk-ant-\'"$(rm -rf /)"}');
  });

  it('says undefined for a missing item and removes one', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    assert.equal(await store.get('ai-keys'), undefined);
    await store.set('ai-keys', 'x');
    await store.set('ai-keys', undefined);
    assert.equal(await store.get('ai-keys'), undefined);
    await store.set('ai-keys', undefined);
  });

  it('throws on any other failure instead of reading it as "no key"', async () => {
    const store = keychainStore(async () => ({ code: 51, stdout: '' }));
    await assert.rejects(store.get('ai-keys'), /exit 51/);
  });

  it('stores a value too long for one security line in parts and reads it back whole (#speakapp)', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    // The SpeakApp OAuth state: discovery metadata alone is about 3 KB of JSON.
    const value = JSON.stringify({ discovery: { metadata: 'm'.repeat(3_000), é: 'ü✓'.repeat(400) }, state: 's'.repeat(43) });
    assert.equal(keychainWriteLine('Renaski', 'speakapp-credentials', value), null);
    await store.set('speakapp-credentials', value);
    assert.ok(fake.items.size > 2, 'written in parts');
    assert.ok(fake.items.get('speakapp-credentials')!.startsWith('applypack-chunked:v1:'));
    assert.equal(await store.get('speakapp-credentials'), value);
  });

  it('drops the parts when a value shrinks back to one item, and on delete', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    await store.set('speakapp-credentials', 'x'.repeat(10_000));
    await store.set('speakapp-credentials', 'small');
    assert.deepEqual([...fake.items.keys()], ['speakapp-credentials']);
    assert.equal(await store.get('speakapp-credentials'), 'small');
    await store.set('speakapp-credentials', 'y'.repeat(10_000));
    await store.set('speakapp-credentials', undefined);
    assert.equal(fake.items.size, 0);
  });

  it('refuses parts that no longer add up instead of returning a wrong value', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    await store.set('speakapp-credentials', 'z'.repeat(10_000));
    fake.items.set('speakapp-credentials:part:2', 'AAAA');
    await assert.rejects(store.get('speakapp-credentials'), /do not match/);
    fake.items.delete('speakapp-credentials:part:2');
    await assert.rejects(store.get('speakapp-credentials'), /missing/);
  });

  it('never builds a line past the limit', () => {
    assert.ok(keychainWriteLine('Renaski', 'ai-keys', 'v'.repeat(1_800)));
    assert.equal(keychainWriteLine('Renaski', 'ai-keys', 'v'.repeat(2_000)), null);
    const size = keychainPartSize('Renaski', 'speakapp-credentials');
    const line = keychainWriteLine('Renaski', 'speakapp-credentials:part:64', 'A'.repeat(size));
    assert.ok(line && Buffer.byteLength(line) <= KEYCHAIN_LINE_MAX);
  });

  it('refuses an account name that could be read as another option', async () => {
    const store = keychainStore(fakeSecurity().exec);
    await assert.rejects(store.get('-a x'), /bad account/);
    await assert.rejects(store.set('a\nadd', 'v'), /bad account/);
  });

  // `security … -w` returns a non-ASCII password as hex, so a short Hebrew or
  // accented value read back wrong (treated as missing) before it was stored
  // base64 behind a marker. Plain-ASCII items keep the raw one-item format.
  it('keychainItemValue wraps only what is not plain ASCII, reversibly', () => {
    assert.equal(keychainItemValue('plain-ascii-123'), 'plain-ascii-123');
    for (const value of ['שלום', 'café', '✓', 'applypack-utf8:v1:x', 'applypack-chunked:v1:x', 'a\nb']) {
      const item = keychainItemValue(value);
      assert.ok(item.startsWith('applypack-utf8:v1:'), `wrapped: ${value}`);
      assert.ok(/^[\x20-\x7e]*$/.test(item), 'item is plain ASCII');
      assert.equal(Buffer.from(item.slice('applypack-utf8:v1:'.length), 'base64').toString('utf8'), value);
    }
  });

  it('round-trips short non-ASCII values (Hebrew, accents, symbols, emoji)', async () => {
    for (const value of ['שלום עולם', 'café résumé', 'ü✓€', '面接の記録', '🎙️ recording']) {
      const fake = fakeSecurity();
      const store = keychainStore(fake.exec);
      await store.set('speakapp-credentials', value);
      assert.ok(fake.items.get('speakapp-credentials')!.startsWith('applypack-utf8:v1:'), 'stored base64-wrapped');
      assert.equal(await store.get('speakapp-credentials'), value);
    }
  });

  it('keeps plain-ASCII values in the raw one-item format (existing items read unchanged)', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    await store.set('ai-keys', '{"anthropic_api":"sk-ant-123"}');
    assert.equal(fake.items.get('ai-keys'), '{"anthropic_api":"sk-ant-123"}');
    // An item written before this change, raw ASCII, still reads back as-is.
    fake.items.set('source-keys', 'plain-ascii-token');
    assert.equal(await store.get('source-keys'), 'plain-ascii-token');
  });

  it('round-trips a value whose UTF-8 bytes straddle the one-line boundary', async () => {
    for (const chars of [1_200, 1_260, 1_280, 1_900]) {
      const fake = fakeSecurity();
      const store = keychainStore(fake.exec);
      const value = `שלום${'x'.repeat(chars)}`; // Hebrew prefix forces the base64 wrapper
      await store.set('speakapp-credentials', value);
      assert.equal(await store.get('speakapp-credentials'), value, `len ${chars}`);
    }
  });

  it('round-trips a long non-ASCII value as parts and reads it back whole', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    const value = JSON.stringify({ transcript: 'ראיון עבודה: '.repeat(2_000), ok: '✓' });
    await store.set('speakapp-credentials', value);
    assert.ok(fake.items.size > 2, 'written in parts');
    assert.ok(fake.items.get('speakapp-credentials')!.startsWith('applypack-chunked:v1:'));
    assert.equal(await store.get('speakapp-credentials'), value);
  });

  it('a value that literally begins with a marker is wrapped, not misread', async () => {
    const fake = fakeSecurity();
    const store = keychainStore(fake.exec);
    const value = 'applypack-utf8:v1:not-really-base64';
    await store.set('ai-keys', value);
    assert.equal(await store.get('ai-keys'), value);
  });

  it('survives a process restart: a fresh store reads what another wrote (Unicode)', async () => {
    const items = new Map<string, string>();
    await keychainStore(fakeSecurity(items).exec).set('speakapp-credentials', 'עברית ✓ café');
    // A new store sharing only the on-disk Keychain items, as after a restart.
    assert.equal(await keychainStore(fakeSecurity(items).exec).get('speakapp-credentials'), 'עברית ✓ café');
  });
});

describe('fileStore', () => {
  it('keeps values in a file only its owner can read', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'secrets-'));
    const file = path.join(dir, 'nested', 'secrets.json');
    const store = fileStore(file);
    assert.equal(await store.get('ai-keys'), undefined);
    await store.set('ai-keys', 'one');
    await store.set('source-keys', 'two');
    await store.set('ai-keys', undefined);
    assert.equal(await store.get('ai-keys'), undefined);
    assert.equal(await store.get('source-keys'), 'two');
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { 'source-keys': 'two' });
  });
});

describe('memoryStore', () => {
  it('stores and removes', async () => {
    const store = memoryStore();
    await store.set('ai-keys', 'v');
    assert.equal(await store.get('ai-keys'), 'v');
    await store.set('ai-keys', undefined);
    assert.equal(await store.get('ai-keys'), undefined);
  });
});

describe('secretStoreKindFor', () => {
  it('uses the Keychain on macOS and the file elsewhere', () => {
    assert.equal(secretStoreKindFor('darwin', {}), 'keychain');
    assert.equal(secretStoreKindFor('linux', {}), 'file');
    assert.equal(secretStoreKindFor('win32', {}), 'file');
  });

  it('takes the override and rejects an unknown one', () => {
    assert.equal(secretStoreKindFor('darwin', { APPLYPACK_SECRET_STORE: 'file' }), 'file');
    assert.equal(secretStoreKindFor('linux', { APPLYPACK_SECRET_STORE: ' Memory ' }), 'memory');
    assert.throws(() => secretStoreKindFor('linux', { APPLYPACK_SECRET_STORE: 'db' }), /keychain, sealed, file or memory/);
  });

  it('puts the file in the data folder, outside the database folder a snapshot copies', () => {
    const file = secretFilePath({}, 'darwin', '/Users/e');
    assert.equal(file, '/Users/e/Library/Application Support/Renaski/secrets.json');
  });
});
