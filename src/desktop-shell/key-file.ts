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
 *
 * One case is not a lock-out: a key file that does not open, in a profile where
 * nothing has been sealed yet (a first start that ended before Windows kept its
 * own part, or a `Local State` that was reset). Nothing can be lost by a new key
 * there, so the old file is set aside under a dated name, never deleted, and a
 * new key is made and checked.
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

const DAMAGED = 'The protection key of your data is damaged. Nothing was changed. Put the whole data folder back from a copy.';
const NOT_OPENED =
  'Windows could not open the protection key of your data. That happens when Renaski runs under another Windows account than the one that made the data, ' +
  'or when shell\\Local State in the data folder is missing or was changed. Nothing was changed. Start Renaski under the account that made the data, or put the whole data folder back from a copy.';

/** Why a key file did not give a key: it could not be read as one, or Windows would not open it. */
class Unusable extends Error {
  constructor(readonly refusal: string) {
    super(refusal);
  }
}

function decode(text: string): Buffer {
  const key = Buffer.from(text, 'base64');
  if (key.length !== MASTER_KEY_BYTES) throw new Unusable(DAMAGED);
  return key;
}

const hasSealedData = (dataDir: string): boolean => SEALED_DATA.some((name) => fs.existsSync(path.join(dataDir, name)));

/** The dated name an unusable key file is kept under; never one that exists. */
export function unusableName(file: string, now: Date, exists: (file: string) => boolean): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  for (let n = 0; ; n++) {
    const candidate = `${file}.unusable-${stamp}${n === 0 ? '' : `-${n}`}`;
    if (!exists(candidate)) return candidate;
  }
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
export async function profileKey(dataDir: string, protector: KeyProtector, now: () => Date = () => new Date()): Promise<Buffer> {
  if (!(await protector.available())) throw new KeyFileError('Windows could not offer its secure storage, so Renaski did not open or create your data.');
  const file = path.join(dataDir, KEY_FILE);
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new KeyFileError('The protection key of your data could not be read.');
  }
  if (text === null) {
    if (hasSealedData(dataDir)) {
      throw new KeyFileError(`The protection key of your data (${KEY_FILE}) is missing, and the data needs it. Put the whole data folder back from a copy. Nothing was changed.`);
    }
    const key = newMasterKey();
    await write(file, key, protector);
    return key;
  }
  try {
    const { key, rewrap } = await open(text, protector);
    if (rewrap) await write(file, key, protector);
    return key;
  } catch (err) {
    if (!(err instanceof Unusable)) throw err;
    // Data this key sealed would be lost to a new one: nothing is replaced, renamed or deleted.
    if (hasSealedData(dataDir)) throw new KeyFileError(err.refusal);
    const aside = unusableName(file, now(), fs.existsSync);
    fs.renameSync(file, aside);
    const key = newMasterKey();
    await write(file, key, protector);
    return key;
  }
}

async function open(text: string, protector: KeyProtector): Promise<{ key: Buffer; rewrap: boolean }> {
  let wrapped: Buffer;
  try {
    const parsed = JSON.parse(text) as { format?: unknown; wrapped?: unknown };
    if (parsed.format !== FORMAT || typeof parsed.wrapped !== 'string') throw new Error('shape');
    wrapped = Buffer.from(parsed.wrapped, 'base64');
  } catch {
    throw new Unusable(DAMAGED);
  }
  let opened: { text: string; rewrap: boolean };
  try {
    opened = await protector.unprotect(wrapped);
  } catch {
    throw new Unusable(NOT_OPENED);
  }
  return { key: decode(opened.text), rewrap: opened.rewrap };
}
