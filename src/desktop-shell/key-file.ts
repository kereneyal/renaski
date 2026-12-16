import fs from 'node:fs';
import path from 'node:path';
import { MASTER_KEY_BYTES, newMasterKey } from '../secrets/seal';

/*
 * The shell's side of a Windows profile's protection key. The random key lives
 * in `secret-key.json` in the data folder, wrapped by Electron's safeStorage
 * (DPAPI, the signed-in Windows account); only the Electron main process can
 * unwrap it. safeStorage keeps part of what it needs in `shell/Local State`
 * beside it, so the data folder is kept whole or not at all.
 *
 * Fails closed: without the system's protection, or without the key that data
 * already sealed needs, Renaski does not start. It never writes an unwrapped
 * key and never makes a second key over data a first one sealed.
 */

const KEY_FILE = 'secret-key.json';
const FORMAT = 'renaski-wrapped-key/1';
/** What a profile holds that only its first key opens. */
const SEALED_DATA = ['secrets.sealed.json', 'db.json', path.join('postgres', 'PG_VERSION')];

/** The operating system's protection, as Electron offers it. Injected in tests. */
export interface KeyProtector {
  available(): Promise<boolean>;
  protect(text: string): Promise<Buffer>;
  unprotect(wrapped: Buffer): Promise<{ text: string; rewrap: boolean }>;
}

export class KeyFileError extends Error {
  override name = 'KeyFileError';
}

function decode(text: string): Buffer {
  const key = Buffer.from(text, 'base64');
  if (key.length !== MASTER_KEY_BYTES) throw new KeyFileError('The protection key of your data is damaged. Nothing was changed.');
  return key;
}

async function write(file: string, key: Buffer, protector: KeyProtector): Promise<void> {
  const text = key.toString('base64');
  const wrapped = await protector.protect(text);
  if (wrapped.includes(Buffer.from(text)) || wrapped.includes(key)) throw new KeyFileError('Windows did not protect the key of your data, so it was not written.');
  // Opened again before it is relied on: a key that cannot come back would lock the data it seals.
  if ((await protector.unprotect(wrapped)).text !== text) throw new KeyFileError('Windows could not give back the key it protected, so it was not written.');
  const partial = `${file}.partial`;
  fs.writeFileSync(partial, `${JSON.stringify({ format: FORMAT, wrapped: wrapped.toString('base64') })}\n`, { mode: 0o600 });
  fs.renameSync(partial, file);
}

/** The profile's key: opened when there is one, made when the profile is new, refused in every other case. */
export async function profileKey(dataDir: string, protector: KeyProtector): Promise<Buffer> {
  if (!(await protector.available())) throw new KeyFileError('Windows could not offer its secure storage, so Renaski did not open or create your data.');
  const file = path.join(dataDir, KEY_FILE);
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new KeyFileError('The protection key of your data could not be read.');
  }
  if (text === null) {
    if (SEALED_DATA.some((name) => fs.existsSync(path.join(dataDir, name)))) {
      throw new KeyFileError(`The protection key of your data (${KEY_FILE}) is missing, and the data needs it. Put the whole data folder back from a copy. Nothing was changed.`);
    }
    const key = newMasterKey();
    await write(file, key, protector);
    return key;
  }
  let wrapped: Buffer;
  try {
    const parsed = JSON.parse(text) as { format?: unknown; wrapped?: unknown };
    if (parsed.format !== FORMAT || typeof parsed.wrapped !== 'string') throw new Error('shape');
    wrapped = Buffer.from(parsed.wrapped, 'base64');
  } catch {
    throw new KeyFileError('The protection key of your data is damaged. Nothing was changed.');
  }
  let opened: { text: string; rewrap: boolean };
  try {
    opened = await protector.unprotect(wrapped);
  } catch {
    throw new KeyFileError('Windows could not open the protection key of your data. It opens only for the Windows account that made it. Nothing was changed.');
  }
  const key = decode(opened.text);
  if (opened.rewrap) await write(file, key, protector);
  return key;
}
