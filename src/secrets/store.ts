import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dataDirFor } from '../local/data-dir';
import { assertIsolation, keychainServiceFor } from '../local/desktop-mode';
import { failIsolation, inProductionDataDir, testIsolationActive } from '../test-isolation';
import { masterKey } from './master-key';
import { openText, sealText } from './seal';

/*
 * Where secrets live (ADR 1002): never in the database, so they never reach a
 * snapshot, a dump or a log line. On macOS the login Keychain holds them, read
 * and written through /usr/bin/security; the Windows app seals each value with
 * a key the operating system protects; elsewhere a 0600 file in the data folder, beside the database but outside it. Each item holds one JSON value,
 * so a kind of secret (all AI keys, all source keys) is one read.
 *
 * No logging here: a value leaves this module only as a return value.
 */

export const SECRET_STORE_ENV = 'APPLYPACK_SECRET_STORE';
/** The legacy install's service; a desktop app has its own (`local/desktop-mode.ts:keychainServiceFor`). */
const KEYCHAIN_SERVICE = 'Renaski';
const SECURITY_BIN = '/usr/bin/security';
// `security` exits with 44 when the item does not exist.
const KEYCHAIN_NOT_FOUND = 44;
const EXEC_TIMEOUT_MS = 10_000;

/** A failure of the store itself (the Keychain or the file), never carrying a value. */
export class SecretStoreError extends Error {
  override name = 'SecretStoreError';
}

/** The protection key did not reach this process (a Windows profile): nothing can be opened until Renaski restarts. */
export class KeyUnavailableError extends SecretStoreError {
  override name = 'KeyUnavailableError';
  /** Set when the launcher never answered: a code the person can report. Never the key. */
  diagnosticCode?: string;
}

export type SecretStoreKind = 'keychain' | 'sealed' | 'file' | 'memory';

export interface SecretStore {
  readonly kind: SecretStoreKind;
  get(account: string): Promise<string | undefined>;
  /** Stores `value`, or removes the item when `value` is undefined. */
  set(account: string, value: string | undefined): Promise<void>;
}

export interface ExecResult {
  code: number;
  stdout: string;
}

/** Runs a program without a shell; `input` goes to its stdin. Injected in tests. */
export type Exec = (file: string, args: readonly string[], input?: string) => Promise<ExecResult>;

/** The real program runner. Under test isolation it runs nothing: no test reaches the Keychain (src/test-isolation.ts). */
export const execNode: Exec = (file, args, input) =>
  new Promise((resolve, reject) => {
    if (testIsolationActive(process.env)) failIsolation(`a test reached the native secret store (${path.basename(file)})`);
    const child = execFile(file, [...args], { timeout: EXEC_TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
      if (err && typeof err.code !== 'number') {
        reject(new SecretStoreError(`${path.basename(file)} did not run: ${err.message}`));
        return;
      }
      resolve({ code: typeof err?.code === 'number' ? err.code : 0, stdout });
    });
    if (input !== undefined) child.stdin?.end(input);
  });

function assertAccount(account: string): void {
  if (!/^[a-z0-9:_-]{1,64}$/i.test(account)) throw new Error(`secret store: bad account name "${account}"`);
}

/*
 * `security -i` reads its commands a line at a time into a fixed buffer
 * (measured on macOS 26: a 4 200-byte line is cut, the cut-off part stored
 * and the rest run as an unknown command). A value whose command line would
 * pass KEYCHAIN_LINE_MAX is therefore stored in parts: its base64 split across
 * `<account>:part:<n>` items, and the account's own item a pointer holding the
 * part count and the value's SHA-256, written last so a reader never sees a
 * half-written value as whole.
 */
export const KEYCHAIN_LINE_MAX = 3_800;
const CHUNK_MARKER = 'applypack-chunked:v1:';
const UTF8_MARKER = 'applypack-utf8:v1:';
const MAX_PARTS = 64;
const partAccount = (account: string, n: number): string => `${account}:part:${n}`;
const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/*
 * `security … -w` prints a generic password verbatim only when every byte is
 * printable 7-bit ASCII; any other byte (a `é`, a `✓`, a control char) makes it
 * print the password as a hex string instead, which `read` would hand back as
 * literal hex. So a value that is not plain ASCII — or that would collide with a
 * marker — is stored base64 behind UTF8_MARKER, which is itself pure ASCII and
 * round-trips; plain-ASCII values keep the raw one-item format, so items written
 * before this (all ASCII in practice) read back unchanged.
 */
const isAsciiSafe = (value: string): boolean => /^[\x20-\x7e]*$/.test(value);
const hasMarker = (value: string): boolean => value.startsWith(CHUNK_MARKER) || value.startsWith(UTF8_MARKER);

/** The ASCII-safe Keychain item value for `value` (itself when plain ASCII, else a base64 wrapper). Pure. */
export function keychainItemValue(value: string): string {
  return isAsciiSafe(value) && !hasMarker(value) ? value : `${UTF8_MARKER}${Buffer.from(value, 'utf8').toString('base64')}`;
}

/** The one stdin line that stores `value`, or null when it would not fit in one line. Pure. */
export function keychainWriteLine(service: string, account: string, value: string): string | null {
  const line = `add-generic-password -U -s ${service} -a ${account} -X ${Buffer.from(value, 'utf8').toString('hex')}\n`;
  return Buffer.byteLength(line, 'utf8') <= KEYCHAIN_LINE_MAX ? line : null;
}

/** How many base64 characters fit in one part's line. Pure. */
export function keychainPartSize(service: string, account: string): number {
  const prefix = `add-generic-password -U -s ${service} -a ${partAccount(account, MAX_PARTS)} -X \n`;
  return Math.floor((KEYCHAIN_LINE_MAX - prefix.length) / 2);
}

/**
 * The macOS login Keychain. Writes go through `security -i` on stdin with the
 * value hex-encoded (-X), so a secret never appears in a process list and
 * needs no quoting; a value too long for one line is stored in parts.
 */
export function keychainStore(exec: Exec = execNode, service = KEYCHAIN_SERVICE): SecretStore {
  async function read(account: string): Promise<string | undefined> {
    const out = await exec(SECURITY_BIN, ['find-generic-password', '-s', service, '-a', account, '-w']);
    if (out.code === KEYCHAIN_NOT_FOUND) return undefined;
    if (out.code !== 0) throw new SecretStoreError(`keychain: read failed (exit ${out.code})`);
    const value = out.stdout.replace(/\n$/, '');
    return value.length > 0 ? value : undefined;
  }
  async function write(account: string, value: string): Promise<void> {
    const line = keychainWriteLine(service, account, value);
    if (!line) throw new SecretStoreError('keychain: value too long for one item');
    const out = await exec(SECURITY_BIN, ['-i'], line);
    if (out.code !== 0) throw new SecretStoreError(`keychain: write failed (exit ${out.code})`);
  }
  async function remove(account: string): Promise<boolean> {
    const out = await exec(SECURITY_BIN, ['delete-generic-password', '-s', service, '-a', account]);
    if (out.code !== 0 && out.code !== KEYCHAIN_NOT_FOUND) throw new SecretStoreError(`keychain: delete failed (exit ${out.code})`);
    return out.code === 0;
  }
  async function removePartsFrom(account: string, first: number): Promise<void> {
    for (let n = first; n <= MAX_PARTS; n += 1) if (!(await remove(partAccount(account, n)))) return;
  }
  return {
    kind: 'keychain',
    async get(account) {
      assertAccount(account);
      const value = await read(account);
      if (value === undefined) return undefined;
      if (value.startsWith(UTF8_MARKER)) return Buffer.from(value.slice(UTF8_MARKER.length), 'base64').toString('utf8');
      if (!value.startsWith(CHUNK_MARKER)) return value;
      const [countText, digest] = value.slice(CHUNK_MARKER.length).split(':');
      const count = Number(countText);
      if (!Number.isInteger(count) || count < 1 || count > MAX_PARTS) throw new SecretStoreError('keychain: stored parts are unreadable');
      let joined = '';
      for (let n = 1; n <= count; n += 1) {
        const part = await read(partAccount(account, n));
        if (part === undefined) throw new SecretStoreError('keychain: a stored part is missing');
        joined += part;
      }
      const whole = Buffer.from(joined, 'base64').toString('utf8');
      if (sha256(whole) !== digest) throw new SecretStoreError('keychain: stored parts do not match');
      return whole;
    },
    async set(account, value) {
      assertAccount(account);
      if (value === undefined) {
        await remove(account);
        await removePartsFrom(account, 1);
        return;
      }
      const item = keychainItemValue(value);
      if (keychainWriteLine(service, account, item)) {
        await write(account, item);
        await removePartsFrom(account, 1);
        return;
      }
      const encoded = Buffer.from(value, 'utf8').toString('base64');
      const size = keychainPartSize(service, account);
      const count = Math.ceil(encoded.length / size);
      if (count > MAX_PARTS) throw new SecretStoreError('keychain: value too long to store');
      for (let n = 1; n <= count; n += 1) await write(partAccount(account, n), encoded.slice((n - 1) * size, n * size));
      await write(account, `${CHUNK_MARKER}${count}:${sha256(value)}`);
      await removePartsFrom(account, count + 1);
    },
  };
}

/** A JSON file readable by its owner only — the store where there is no Keychain. */
/** Under test isolation, a store's file may not be in a real install's data folder. Paths only; nothing is read. */
function refuseProductionFile(file: string): void {
  if (testIsolationActive(process.env) && inProductionDataDir(file, process.platform, process.env, os.homedir())) {
    failIsolation(`a test opened a secret file in a real Renaski data folder (${path.basename(file)})`);
  }
}

export function fileStore(file: string): SecretStore {
  refuseProductionFile(file);
  async function readAll(): Promise<Record<string, string>> {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new SecretStoreError(`secret file unreadable: ${file}`);
    }
  }
  return {
    kind: 'file',
    async get(account) {
      assertAccount(account);
      const value = (await readAll())[account];
      return typeof value === 'string' && value.length > 0 ? value : undefined;
    },
    async set(account, value) {
      assertAccount(account);
      const all = await readAll();
      if (value === undefined) delete all[account];
      else all[account] = value;
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(all), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, file);
    },
  };
}

const SEALED_FORMAT = 'renaski-sealed-secrets/1';

/**
 * The Windows app's store: one JSON file, every value sealed on its own
 * (seal.ts) and bound to its account name. Whatever is wrong — no key, a
 * changed byte, a file of another shape, an unprotected `secrets.json` beside
 * it — is an error. Nothing is read as "no secret", and nothing is written in the clear.
 */
export function sealedStore(file: string, key: () => Promise<Buffer>, unprotected: string): SecretStore {
  refuseProductionFile(file);
  refuseProductionFile(unprotected);
  const purpose = (account: string): string => `secret:${account}`;
  async function readAll(): Promise<Record<string, string>> {
    if (existsSync(unprotected)) throw new SecretStoreError(`an unprotected secret file is in this profile: ${unprotected}. Renaski does not use it; delete it, and enter its keys again`);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new SecretStoreError(`secret file unreadable: ${file}`);
    }
    try {
      const parsed = JSON.parse(text) as { format?: unknown; items?: unknown };
      if (parsed.format === SEALED_FORMAT && parsed.items && typeof parsed.items === 'object' && !Array.isArray(parsed.items)) return parsed.items as Record<string, string>;
    } catch {
      // Reported below, as any other shape is.
    }
    throw new SecretStoreError(`secret file damaged: ${file}`);
  }
  async function opened(): Promise<Buffer> {
    try {
      return await key();
    } catch (err) {
      const unavailable = new KeyUnavailableError(err instanceof Error ? err.message : 'no protection key');
      if ((err as { code?: unknown }).code === 'KEY-NO-REPLY') unavailable.diagnosticCode = 'KEY-NO-REPLY';
      throw unavailable;
    }
  }
  return {
    kind: 'sealed',
    async get(account) {
      assertAccount(account);
      const master = await opened();
      const sealed = (await readAll())[account];
      if (sealed === undefined) return undefined;
      try {
        return openText(master, purpose(account), sealed) || undefined;
      } catch {
        throw new SecretStoreError(`the stored secret "${account}" does not open: it was changed, or belongs to another profile`);
      }
    },
    async set(account, value) {
      assertAccount(account);
      const master = await opened();
      const items = await readAll();
      if (value === undefined) delete items[account];
      else items[account] = sealText(master, purpose(account), value);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ format: SEALED_FORMAT, items }), { mode: 0o600 });
      await rename(tmp, file);
    },
  };
}

/** Process memory only — tests and the route smoke. */
export function memoryStore(): SecretStore {
  const items = new Map<string, string>();
  return {
    kind: 'memory',
    async get(account) {
      return items.get(account);
    },
    async set(account, value) {
      if (value === undefined) items.delete(account);
      else items.set(account, value);
    },
  };
}

export function secretFilePath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  return path.join(dataDirFor(platform, env, home), 'secrets.json');
}

/** Which store this process uses: the env override, else the Keychain on macOS and the file elsewhere. Pure. */
export function secretStoreKindFor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): SecretStoreKind {
  const chosen = env[SECRET_STORE_ENV]?.trim().toLowerCase();
  if (chosen === 'keychain' || chosen === 'sealed' || chosen === 'file' || chosen === 'memory') return chosen;
  if (chosen) throw new Error(`${SECRET_STORE_ENV} must be keychain, sealed, file or memory, not "${chosen}"`);
  return platform === 'darwin' ? 'keychain' : 'file';
}

let active: SecretStore | null = null;

export function secretStore(): SecretStore {
  if (active) return active;
  // Checked again here, for a script that reaches the store without config.ts: a desktop process never opens
  // the legacy install's Keychain service or folder, nor the other desktop profile's (ADR 1064, P1-1).
  assertIsolation(process.env, { platform: process.platform, home: os.homedir(), underLauncher: typeof process.send === 'function' });
  // A test gets the memory store and nothing else, whatever it asks for (src/test-isolation.ts).
  if (testIsolationActive(process.env)) {
    const chosen = process.env[SECRET_STORE_ENV]?.trim().toLowerCase();
    if (chosen && chosen !== 'memory') failIsolation(`${SECRET_STORE_ENV}=${chosen} was asked for; tests use the memory store only`);
    active = memoryStore();
    return active;
  }
  const kind = secretStoreKindFor(process.platform, process.env);
  active =
    kind === 'keychain'
      ? keychainStore(execNode, keychainServiceFor(process.env))
      : kind === 'memory'
        ? memoryStore()
        : kind === 'sealed'
          ? sealedStore(path.join(dataDirFor(process.platform, process.env, os.homedir()), 'secrets.sealed.json'), masterKey, secretFilePath(process.env, process.platform, os.homedir()))
        : fileStore(secretFilePath(process.env, process.platform, os.homedir()));
  return active;
}

/** Tests swap the store; null goes back to the platform's own. */
export function useSecretStore(store: SecretStore | null): void {
  active = store;
}
