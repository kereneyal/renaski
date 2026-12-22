import { randomUUID } from 'node:crypto';
import { MASTER_KEY_BYTES } from './seal';
import { isLauncherMessage, type LauncherMessage } from '../local/supervise';

/*
 * The protection key of a Windows desktop profile, in memory only. The shell
 * unwraps it, hands it to the launcher, and the launcher hands it to the
 * processes it starts, over the IPC channel each already has: never an
 * argument, an environment variable, a file or a log line. A process that is
 * never handed one fails every read and write of a secret; there is no other way in.
 */

export const SEALED_STORE = 'sealed';

export class MasterKeyError extends Error {
  override name = 'MasterKeyError';
}

/**
 * The launcher stayed connected and did not answer within the guard. Rare and explicit: a diagnostic code the person can
 * report. It is not a normal start-up race, which the reply's own id already covers.
 */
export class KeyNoReplyError extends MasterKeyError {
  override name = 'KeyNoReplyError';
  readonly code = 'KEY-NO-REPLY';
}

/** The longest a process waits for the launcher's answer. A guard against a launcher that is alive but stuck, never a race timer. */
export const KEY_REPLY_GUARD_MS = 60_000;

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
const NOT_HANDED_OVER = 'the Renaski app did not hand over the protection key';

/** The part of a process channel this module uses: a child's own `process`, or a launcher's handle to a child. */
export interface KeyChannel {
  pid?: number;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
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
 * A timing line for the desktop log: what happened and when, with the process and never the key. The desktop app
 * writes the launcher's output to desktop.log, so a failed start shows which side waited, and for how long.
 */
function traceKey(text: string): void {
  process.stderr.write(`[secret-key] ${new Date().toISOString()} pid=${process.pid} ${text}\n`);
}

/**
 * The key for this process. The request carries a fresh random id, and only the reply with that id ends the wait.
 * The listener is attached before the request goes out. There is no timer: the launcher always answers, with the
 * key or with the reason it has none, and a launcher that is gone ends the wait by disconnect. A process whose event
 * loop is busy gets its reply when the loop is free again; a late reply is still the answer, never a failure.
 */
export function waitForKey(channel: KeyChannel | undefined, guardMs = KEY_REPLY_GUARD_MS): Promise<Buffer> {
  const started = Date.now();
  return new Promise<Buffer>((resolve, reject) => {
    if (!channel || typeof channel.send !== 'function') {
      reject(new MasterKeyError('this profile’s secrets open only inside the Renaski app'));
      return;
    }
    const requestId = randomUUID();
    let finished = false;
    const guard = setTimeout(() => {
      if (finished) return;
      finish();
      traceKey(`the launcher did not answer within ${guardMs} ms`);
      reject(new KeyNoReplyError(`the Renaski launcher did not answer within ${Math.round(guardMs / 1000)} seconds`));
    }, guardMs);
    const finish = (): void => {
      finished = true;
      clearTimeout(guard);
      // Not at once: what was queued behind the reply is delivered in this same turn, and it is kept, not lost.
      setImmediate(() => {
        channel.off('message', onMessage);
        channel.off('disconnect', onDisconnect);
      });
    };
    const onMessage = (message: unknown): void => {
      if (finished || !isLauncherMessage(message, 'secret-key')) {
        held.push(message);
        return;
      }
      // A reply names the request it answers. A message without an id is the desktop app's own hand-over to the launcher.
      const id = (message as { requestId?: unknown }).requestId;
      if (id !== undefined && id !== requestId) return;
      finish();
      const refused = (message as { refused?: unknown }).refused;
      if (typeof refused === 'string') {
        traceKey('the launcher has no protection key to give');
        reject(new MasterKeyError(NOT_HANDED_OVER));
        return;
      }
      const key = readKeyMessage(message);
      traceKey(key ? `key received after ${Date.now() - started} ms` : 'a key message that is not valid arrived');
      if (key) resolve(key);
      else reject(new MasterKeyError('the protection key that arrived is not valid'));
    };
    const onDisconnect = (): void => {
      if (finished) return;
      finish();
      traceKey('the launcher closed the channel before it handed over the key');
      reject(new MasterKeyError('the launcher stopped before it handed over the protection key'));
    };
    channel.on('message', onMessage);
    channel.on('disconnect', onDisconnect);
    channel.send!({ type: 'secret-key-request', requestId });
    traceKey('key requested from the launcher');
  });
}

/**
 * Starts listening for the key. Called first thing (env-load.ts), because a
 * process reads its other messages from the same channel: Node holds messages
 * back until the first listener, and this one must be there for its own.
 */
export function armMasterKey(): void {
  if (pending) return;
  pending = waitForKey(process as unknown as KeyChannel);
  // Whoever asks for the key gets the failure; a process that never asks is not ended by it.
  pending.catch(() => undefined);
}

/**
 * A launcher's side of the handoff: each process that asks for the key is answered over its own channel, with the
 * request's id. With no key, the answer says so, and the asking process fails at once with the same clear error.
 * The key never goes on a command line or into the environment, and never into a log line.
 */
export function answerKeyRequests(child: KeyChannel, key: Buffer | undefined, label = 'process'): void {
  child.on('message', (message: unknown) => {
    if (!isLauncherMessage(message, 'secret-key-request') || typeof child.send !== 'function') return;
    const requestId = (message as { requestId?: unknown }).requestId;
    if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 64) return;
    if (key) {
      child.send({ type: 'secret-key', requestId, key: key.toString('base64') });
      traceKey(`key answered to ${label} pid=${child.pid ?? 'unknown'}`);
    } else {
      child.send({ type: 'secret-key', requestId, refused: 'no protection key' });
      traceKey(`no key to answer ${label} pid=${child.pid ?? 'unknown'}`);
    }
  });
}

/** The key, once it arrives; rejects when it cannot. */
export function masterKey(): Promise<Buffer> {
  armMasterKey();
  return pending!;
}
