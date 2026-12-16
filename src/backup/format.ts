import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { hasUnsafeInteger } from './exact';

/*
 * The encrypted backup file (ADR 1005). Pure.
 *
 *   "JCBK1\n" · u32 header length · header JSON · ciphertext · 16-byte GCM tag
 *
 * The header is in the clear so a file can be identified without the key —
 * when it was made, the schema it holds, how many rows each table had — and it
 * is the cipher's additional data, so changing a byte of it fails the
 * decryption. Nothing in the header is personal: table names and counts. The
 * body is the gzipped dump, AES-256-GCM with a fresh 96-bit nonce per file.
 */

const MAGIC = Buffer.from('JCBK1\n', 'utf8');
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const RECOVERY_PREFIX = 'jcbk-';
/** The version this build writes. Version 1 files are still read, and refused when they hold a rounded integer. */
const FORMAT_VERSION = 2;

export interface TableSummary {
  name: string;
  rows: number;
  /** sha256 of the table's rows, each as JSON, sorted: the same rows give the same hash in any database. */
  hash: string;
}

export interface BackupHeader {
  /** 1: integers read as JSON numbers (large ones rounded). 2: integers past 2^53 kept exact as strings (exact.ts). */
  v: 1 | 2;
  createdAt: string;
  /** The newest migration applied when the dump was taken: a restore needs the same one. */
  schema: string;
  /** The first 16 hex digits of sha256(key) — which key opens it, without saying the key. */
  keyId: string;
  nonce: string;
  tables: TableSummary[];
}

export interface DumpedTable {
  name: string;
  rows: unknown[];
}

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

export function newBackupKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

export function keyId(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** The key as the person writes it down: `jcbk-` and base64url. */
export function recoveryCode(key: Buffer): string {
  return `${RECOVERY_PREFIX}${key.toString('base64url')}`;
}

export function keyFromRecoveryCode(code: string): Buffer {
  const trimmed = code.trim();
  if (!trimmed.startsWith(RECOVERY_PREFIX)) throw new BackupFormatError('a recovery code starts with jcbk-');
  const key = Buffer.from(trimmed.slice(RECOVERY_PREFIX.length), 'base64url');
  if (key.length !== KEY_BYTES) throw new BackupFormatError('that recovery code is not a whole key');
  return key;
}

/** The rows of one table as one order-free fingerprint. */
export function tableHash(rows: readonly unknown[]): string {
  const lines = rows.map((r) => JSON.stringify(r)).sort();
  const hash = createHash('sha256');
  for (const line of lines) hash.update(line).update('\n');
  return hash.digest('hex');
}

export function summarize(tables: readonly DumpedTable[]): TableSummary[] {
  return tables.map((t) => ({ name: t.name, rows: t.rows.length, hash: tableHash(t.rows) }));
}

export function sealBackup(tables: readonly DumpedTable[], meta: { schema: string; createdAt: Date }, key: Buffer): Buffer {
  if (key.length !== KEY_BYTES) throw new BackupFormatError('a backup key is 32 bytes');
  const nonce = randomBytes(NONCE_BYTES);
  const header: BackupHeader = {
    v: FORMAT_VERSION,
    createdAt: meta.createdAt.toISOString(),
    schema: meta.schema,
    keyId: keyId(key),
    nonce: nonce.toString('base64'),
    tables: summarize(tables),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(headerBytes.length);
  const body = gzipSync(Buffer.from(tables.map((t) => JSON.stringify(t)).join('\n'), 'utf8'));
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(headerBytes);
  const sealed = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([MAGIC, length, headerBytes, sealed, cipher.getAuthTag()]);
}

/** The header alone — no key needed. */
export function readHeader(file: Buffer): { header: BackupHeader; headerBytes: Buffer; rest: Buffer } {
  if (file.length < MAGIC.length + 4 || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupFormatError('not a Renaski backup file');
  const length = file.readUInt32BE(MAGIC.length);
  const start = MAGIC.length + 4;
  if (file.length < start + length + TAG_BYTES) throw new BackupFormatError('the backup file is cut short');
  const headerBytes = file.subarray(start, start + length);
  let header: BackupHeader;
  try {
    header = JSON.parse(headerBytes.toString('utf8')) as BackupHeader;
  } catch {
    throw new BackupFormatError('the backup header is damaged');
  }
  if ((header.v !== 1 && header.v !== 2) || typeof header.nonce !== 'string' || !Array.isArray(header.tables)) throw new BackupFormatError('unknown backup version');
  return { header, headerBytes, rest: file.subarray(start + length) };
}

export function openBackup(file: Buffer, key: Buffer): { header: BackupHeader; tables: DumpedTable[] } {
  const { header, headerBytes, rest } = readHeader(file);
  if (header.keyId !== keyId(key)) throw new BackupFormatError('this backup was made with another key');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.nonce, 'base64'));
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(rest.subarray(rest.length - TAG_BYTES));
  let body: Buffer;
  try {
    body = Buffer.concat([decipher.update(rest.subarray(0, rest.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new BackupFormatError('the backup file was changed or damaged: it does not decrypt');
  }
  const text = gunzipSync(body).toString('utf8');
  const tables = text.length === 0 ? [] : text.split('\n').map((line) => JSON.parse(line) as DumpedTable);
  if (header.v === 1 && tables.some((t) => hasUnsafeInteger(t.rows))) {
    throw new BackupFormatError('this backup was made before large integers were kept exactly: some of its numbers past 2^53 are already rounded, so it cannot be restored without changing them');
  }
  const check = summarize(tables);
  for (const [i, s] of header.tables.entries()) {
    if (check[i]?.name !== s.name || check[i]?.hash !== s.hash) throw new BackupFormatError(`table ${s.name} does not match its header`);
  }
  return { header, tables };
}
