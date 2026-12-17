import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

/*
 * Authenticated encryption for what a Windows desktop install keeps on disk
 * (its keys and its database password). Pure. One random 256-bit key per
 * profile, AES-256-GCM, a fresh nonce for every value, and the value's purpose
 * bound in as associated data, so a sealed value moved to another place in the
 * file does not open there. The key itself never comes near this file system:
 * the shell keeps it wrapped by the operating system (desktop-shell/key-file.ts).
 */

export const MASTER_KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';

/** A value that does not open: the wrong key, a changed byte, another purpose, or not a sealed value. Never carries the value. */
export class SealError extends Error {
  override name = 'SealError';
}

export const newMasterKey = (): Buffer => randomBytes(MASTER_KEY_BYTES);

function checkKey(key: Buffer): void {
  if (key.length !== MASTER_KEY_BYTES) throw new SealError('the protection key has the wrong length');
}

export function sealText(key: Buffer, purpose: string, text: string): string {
  checkKey(key);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(`renaski:${VERSION}:${purpose}`, 'utf8'));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [VERSION, nonce.toString('base64url'), Buffer.concat([body, cipher.getAuthTag()]).toString('base64url')].join('.');
}

export function openText(key: Buffer, purpose: string, sealed: string): string {
  checkKey(key);
  const [version, nonceText, bodyText, ...rest] = sealed.split('.');
  const nonce = Buffer.from(nonceText ?? '', 'base64url');
  const body = Buffer.from(bodyText ?? '', 'base64url');
  if (version !== VERSION || rest.length > 0 || nonce.length !== NONCE_BYTES || body.length < TAG_BYTES) throw new SealError('not a sealed value');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(`renaski:${VERSION}:${purpose}`, 'utf8'));
  decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    throw new SealError('a sealed value does not open with this key, or was changed');
  }
}

const SCRAM_ITERATIONS = 4096;

/**
 * The SCRAM-SHA-256 verifier Postgres itself would store for `password`
 * (RFC 5803). `initdb` reads the first password from a file; handed this
 * instead, the server stores it as it is, so the password never touches the
 * disk. The password is ours (random base64url), so it needs no SASLprep.
 */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16)): string {
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, 'sha256');
  const hmac = (key: Buffer, text: string): Buffer => createHmac('sha256', key).update(text).digest();
  const storedKey = createHash('sha256').update(hmac(salted, 'Client Key')).digest('base64');
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString('base64')}$${storedKey}:${hmac(salted, 'Server Key').toString('base64')}`;
}
