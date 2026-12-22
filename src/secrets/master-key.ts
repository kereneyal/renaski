import { MASTER_KEY_BYTES } from './seal';
import { isLauncherMessage, type LauncherMessage } from '../local/supervise';

/*
 * The protection key of a Windows desktop profile, in memory only. The shell
 * unwraps it, hands it to the launcher, and the launcher hands it to the
 * processes it starts, over the IPC channel each already has: never an
 * argument, an environment variable, a file or a log line. A process that is
 * never handed one fails every read and write of a secret; there is no other way in.
 */

const KEY_WAIT_MS = 15_000;
export const SEALED_STORE = 'sealed';

export class MasterKeyError extends Error {
  override name = 'MasterKeyError';
}

/** The key out of a `secret-key` message, or null when it is not one of the right length. */
export function readKeyMessage(message: unknown): Buffer | null {
  if (!isLauncherMessage(message, 'secret-key')) return null;
  const text = (message as { key?: unknown }).key;
  if (typeof text !== 'string') return null;
  const key = Buffer.from(text, 'base64');
  return key.length === MASTER_KEY_BYTES ? key : null;
}

export const keyMessage = (key: Buffer): LauncherMessage => ({ type: 'secret-key', key: key.toString('base64') });

let pending: Promise<Buffer> | null = null;
/** Other messages that came while this module held the channel's only listener. */
const held: unknown[] = [];

/** The part of a process channel this module uses: a child's own `process`, or a launcher's handle to a child. */
export interface KeyChannel {
  pid?: number;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  off(event: 'message', listener: (message: unknown) => void): unknown;
  send?(message: unknown): unknown;
}

/**
 * The launcher's message of this type, when it came before its own listener did. Node queues messages until there is
 * a listener and then delivers them all at once, so a stop or a token sent just after the key would otherwise be lost.
 */
export function heldMessage(type: LauncherMessage['type']): unknown {
  return held.find((m) => isLauncherMessage(m, type));
}

/**
 * Waits for the key on `channel`. The listener is attached first, and only then is the key requested: the answer
 * can never be sent to a process that is not yet listening, so it does not depend on Node's queueing. Rejects,
 * with no fallback, when no valid key arrives in time.
 */
/**
 * A timing line for the desktop log: what happened and when, with the process and never the key. The desktop app
 * writes the launcher's output to desktop.log, so a failed start shows which side waited, and for how long.
 */
export function traceKey(text: string): void {
  process.stderr.write(`[secret-key] ${new Date().toISOString()} pid=${process.pid} ${text}\n`);
}

export function waitForKey(channel: KeyChannel | undefined, waitMs = KEY_WAIT_MS): Promise<Buffer> {
  const started = Date.now();
  return new Promise<Buffer>((resolve, reject) => {
    if (!channel || typeof channel.send !== 'function') {
      reject(new MasterKeyError('this profile’s secrets open only inside the Renaski app'));
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      // Not at once: what was queued behind the key is delivered in this same turn.
      setImmediate(() => channel.off('message', onMessage));
    };
    const onMessage = (message: unknown): void => {
      if (!isLauncherMessage(message, 'secret-key')) {
        held.push(message);
        return;
      }
      done();
      const key = readKeyMessage(message);
      traceKey(key ? `key received after ${Date.now() - started} ms` : 'a key message that is not valid arrived');
      if (key) resolve(key);
      else reject(new MasterKeyError('the protection key that arrived is not valid'));
    };
    const timer = setTimeout(() => {
      done();
      traceKey(`no key after ${waitMs} ms; the launcher did not answer this process`);
      reject(new MasterKeyError('the Renaski app did not hand over the protection key'));
    }, waitMs);
    channel.on('message', onMessage);
    channel.send!({ type: 'secret-key-request' });
    traceKey('key requested from the launcher');
  });
}

/**
 * Starts listening for the key. Called first thing (env-load.ts), because a
 * process reads its other messages from the same channel: Node holds messages
 * back until the first listener, and this one must be there for its own.
 */
export function armMasterKey(waitMs = KEY_WAIT_MS): void {
  if (pending) return;
  pending = waitForKey(process as unknown as KeyChannel, waitMs);
  // Whoever asks for the key gets the failure; a process that never asks is not ended by it.
  pending.catch(() => undefined);
}

/**
 * A launcher's side of the handoff: each child that asks for the key is answered with it, over that child's own
 * channel. Nothing else is sent, and the key never goes on a command line or into the environment.
 */
export function answerKeyRequests(child: KeyChannel, key: Buffer, label = 'process'): void {
  child.on('message', (message: unknown) => {
    if (!isLauncherMessage(message, 'secret-key-request') || typeof child.send !== 'function') return;
    child.send(keyMessage(key));
    traceKey(`key answered to ${label} pid=${child.pid ?? 'unknown'}`);
  });
}

/** The key, once it arrives; rejects when it cannot. */
export function masterKey(): Promise<Buffer> {
  armMasterKey();
  return pending!;
}
