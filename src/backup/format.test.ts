import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { BackupFormatError, BackupTooLargeError, headerSpan, keyFromRecoveryCode, keyId, newBackupKey, openBackup, readHeader, readHeaderPrefix, recoveryCode, sealBackup, tableHash } from './format';

const TABLES = [
  { name: 'job', rows: [{ id: 1, title: 'משרת פיתוח בכירה', salary: null }, { id: 2, title: 'Backend Engineer', tags: ['a', 'b'] }] },
  { name: 'resume', rows: [{ id: 1, original: '\\x255044462d', text: 'the user — résumé' }] },
  { name: 'empty', rows: [] },
];
const META = { schema: '20261022080000_event_and_approval', createdAt: new Date('2026-10-22T08:00:00Z') };

describe('encrypted backup file (ADR 1005)', () => {
  it('opens with its key to exactly the rows sealed', () => {
    const key = newBackupKey();
    const { header, tables } = openBackup(sealBackup(TABLES, META, key), key);
    assert.deepEqual(tables, TABLES);
    assert.equal(header.schema, META.schema);
    assert.deepEqual(header.tables.map((t) => [t.name, t.rows]), [['job', 2], ['resume', 1], ['empty', 0]]);
  });

  it('holds no row in the clear, Hebrew or English', () => {
    const file = sealBackup(TABLES, META, newBackupKey());
    for (const word of ['Backend Engineer', 'משרת', 'résumé', '255044462d']) assert.equal(file.includes(Buffer.from(word)), false, word);
  });

  it('two backups of the same rows differ: a fresh nonce each time', () => {
    const key = newBackupKey();
    assert.notDeepEqual(sealBackup(TABLES, META, key), sealBackup(TABLES, META, key));
  });

  it('refuses another key, and says which key it wants without saying the key', () => {
    const key = newBackupKey();
    const file = sealBackup(TABLES, META, key);
    assert.throws(() => openBackup(file, newBackupKey()), /another key/);
    assert.equal(readHeader(file).header.keyId, keyId(key));
    assert.equal(file.includes(key), false);
  });

  it('refuses a changed byte anywhere: header, body or tag', () => {
    const key = newBackupKey();
    const file = sealBackup(TABLES, META, key);
    const headerEnd = 10 + file.readUInt32BE(6);
    for (const at of [headerEnd - 5, headerEnd + 3, file.length - 1]) {
      const bad = Buffer.from(file);
      bad[at] = bad[at]! ^ 0x01;
      assert.throws(() => openBackup(bad, key), BackupFormatError, `byte ${at}`);
    }
  });

  it('refuses what is not a backup, or is cut short', () => {
    assert.throws(() => readHeader(Buffer.from('hello')), /not a Renaski backup/);
    const file = sealBackup(TABLES, META, newBackupKey());
    assert.throws(() => readHeader(file.subarray(0, 40)), /cut short/);
  });

  it('the recovery code round-trips to the key, and a wrong one is refused', () => {
    const key = newBackupKey();
    const code = recoveryCode(key);
    assert.match(code, /^jcbk-[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(keyFromRecoveryCode(` ${code}\n`), key);
    assert.throws(() => keyFromRecoveryCode('abc'), /starts with jcbk-/);
    assert.throws(() => keyFromRecoveryCode('jcbk-short'), /not a whole key/);
  });

  it('a table fingerprint ignores row order and sees any changed value', () => {
    const rows = [{ id: 1 }, { id: 2 }];
    assert.equal(tableHash(rows), tableHash([...rows].reverse()));
    assert.notEqual(tableHash(rows), tableHash([{ id: 1 }, { id: 3 }]));
    assert.notEqual(tableHash(rows), tableHash([{ id: 1 }]));
  });
});

/** A format-1 file, built the way the old writer built it: the same layout, version 1. */
function sealVersion1(tables: { name: string; rows: unknown[] }[], key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const summary = tables.map((t) => ({ name: t.name, rows: t.rows.length, hash: tableHash(t.rows) }));
  const header = { v: 1, createdAt: META.createdAt.toISOString(), schema: META.schema, keyId: keyId(key), nonce: nonce.toString('base64'), tables: summary };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(headerBytes.length);
  const body = gzipSync(Buffer.from(tables.map((t) => JSON.stringify(t)).join('\n'), 'utf8'));
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(headerBytes);
  const sealed = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([Buffer.from('JCBK1\n', 'utf8'), length, headerBytes, sealed, cipher.getAuthTag()]);
}

describe('exact integers (BigInt defect)', () => {
  const EXACT = [{ name: 'job', rows: [
    { id: '9007199254740993', n: 1 },
    { id: '-9223372036854775808', n: null },
    { id: '9223372036854775807', n: 2 },
    { id: 9007199254740991, n: 3 },
  ] }];

  it('keeps every bigint exactly through seal and open, string-held past 2^53', () => {
    const key = newBackupKey();
    const { header, tables } = openBackup(sealBackup(EXACT, META, key), key);
    assert.deepEqual(tables, EXACT);
    assert.equal(header.v, 2);
  });

  it('opens a format-1 file whose integers are all safe', () => {
    const key = newBackupKey();
    const safe = [{ name: 'job', rows: [{ id: 1 }, { id: 9007199254740991 }] }];
    const { header, tables } = openBackup(sealVersion1(safe, key), key);
    assert.equal(header.v, 1);
    assert.deepEqual(tables, safe);
  });

  it('refuses a format-1 file that already holds a rounded integer, with the reason', () => {
    const key = newBackupKey();
    const rounded = [{ name: 'job', rows: [{ id: 1234567890123456800 }] }];
    assert.throws(() => openBackup(sealVersion1(rounded, key), key), (err: unknown) => err instanceof BackupFormatError && /made before large integers/.test(err.message));
  });

  it('opens on another computer from the recovery code alone: the code is the key, nothing of this machine', () => {
    // The first computer: a key in its secret store, a backup sealed with it, and the code shown to the person.
    const here = newBackupKey();
    const file = sealBackup(TABLES, META, here);
    const written = recoveryCode(here);
    // The second computer holds only the file and the words the person wrote down.
    const there = keyFromRecoveryCode(written);
    assert.deepEqual(openBackup(Buffer.from(file), there).tables, TABLES);
    assert.equal(readHeader(file).header.keyId, keyId(there));
    // And no other machine's key opens it, nor a code one character off.
    assert.throws(() => openBackup(file, newBackupKey()), /another key/);
    const last = written.at(-2) === 'A' ? 'B' : 'A';
    assert.throws(() => openBackup(file, keyFromRecoveryCode(`${written.slice(0, -2)}${last}${written.at(-1)}`)), BackupFormatError);
  });

  it('a list reads the header from the first bytes and the size, never the rows', () => {
    const file = sealBackup(TABLES, META, newBackupKey());
    const span = headerSpan(file.subarray(0, 10));
    const { header } = readHeaderPrefix(file.subarray(0, span), file.length);
    assert.equal(header.schema, META.schema);
    assert.deepEqual(header.tables.map((t) => t.rows), [2, 1, 0]);
    assert.throws(() => readHeaderPrefix(file.subarray(0, span), span), /cut short/);
    const huge = Buffer.from(file.subarray(0, 10));
    huge.writeUInt32BE(0xffffffff, 6);
    assert.throws(() => headerSpan(huge), /damaged/);
  });
});

describe('the unpacked rows are bounded (ADR 1082)', () => {
it('a file that unpacks past the limit is refused before it fills memory', () => {
  const open = openBackup;
  const seal = sealBackup;
  const key = newBackupKey();
  // A small file that unpacks large: 4 MB of one character compresses to a few kilobytes.
  const file = seal([{ name: 'job', rows: [{ id: 1, text: 'a'.repeat(4 * 1024 * 1024) }] }], { schema: 's', createdAt: new Date() }, key);
  assert.ok(file.length < 64 * 1024, `the file is small (${file.length} bytes)`);
  assert.throws(() => open(file, key, { maxTextBytes: 1024 * 1024 }), (err: unknown) => err instanceof BackupTooLargeError && err.limitBytes === 1024 * 1024);
  assert.equal(open(file, key, { maxTextBytes: 8 * 1024 * 1024 }).tables[0]?.rows.length, 1);
  assert.equal(open(file, key).tables.length, 1, 'no limit unless the caller sets one');
});
});
