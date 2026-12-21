import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { MasterKeyError, answerKeyRequests, keyMessage, waitForKey, type KeyChannel } from './master-key';
import { isLauncherMessage } from '../local/supervise';
import { newMasterKey } from './seal';

/*
 * The handoff over a real channel: the key arrives though it was sent before
 * the child had loaded, the messages after it still reach their own listeners,
 * and neither the arguments nor the environment ever held it.
 */

const CHILD = `
const { armMasterKey, masterKey } = require(${JSON.stringify(path.join(__dirname, 'master-key.ts'))});
const { receiveDesktopToken, onLauncherStop } = require(${JSON.stringify(path.join(__dirname, '..', 'local', 'child.ts'))});
armMasterKey(Number(process.argv[2]));
const role = process.argv[3];
(async () => {
  const token = role === 'dashboard' ? await receiveDesktopToken(5000) : null;
  const key = await masterKey().then((k) => k.toString('base64'), (e) => 'ERR ' + e.message);
  // As the worker does: the stop listener is added late.
  await new Promise((r) => setTimeout(r, 300));
  onLauncherStop((why) => { process.send({ key, token, why, leaked: JSON.stringify([process.argv, process.env]).includes(key) }, () => process.exit(0)); });
})();
`;

async function runChild(role: string, waitMs: number, messages: object[], late?: object): Promise<{ key: string; token: string | null; why: string; leaked: boolean }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-key-'));
  const file = path.join(dir, 'child.cjs');
  fs.writeFileSync(file, CHILD);
  try {
    return await new Promise((resolve, reject) => {
      const proc = fork(file, [String(waitMs), role], { execArgv: ['--require', require.resolve('tsx/cjs')] });
      for (const m of messages) proc.send(m);
      if (late) setTimeout(() => proc.send(late), 2500);
      // As the launcher does: a child that asks for the key is answered with the key it was given, and only the child's
      // own report ends the wait.
      const keyGiven = messages.find((m) => isLauncherMessage(m, 'secret-key'));
      const giveUp = setTimeout(() => proc.kill('SIGKILL'), 20_000);
      proc.once('exit', () => clearTimeout(giveUp));
      proc.on('message', (m) => {
        if (isLauncherMessage(m, 'secret-key-request')) {
          if (keyGiven) proc.send(keyGiven);
          return;
        }
        resolve(m as never);
      });
      proc.once('error', reject);
      proc.once('exit', (code) => reject(new Error(`the child said nothing (exit ${code})`)));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('dashboard: the key and the token sent together both arrive, and a stop sent later does too', async () => {
  const key = newMasterKey();
  const got = await runChild('dashboard', 5000, [keyMessage(key), { type: 'desktop-auth', token: 'synthetic-token' }], { type: 'shutdown' });
  assert.deepEqual(got, { key: key.toString('base64'), token: 'synthetic-token', why: 'launcher', leaked: false });
});

test('worker: the key, then a stop sent before its listener exists', async () => {
  const key = newMasterKey();
  const got = await runChild('worker', 5000, [keyMessage(key), { type: 'shutdown' }]);
  assert.deepEqual(got, { key: key.toString('base64'), token: null, why: 'launcher', leaked: false });
});

test('a key that is not one, or none in time, is a failure the reader gets', async () => {
  assert.match((await runChild('worker', 5000, [{ type: 'secret-key', key: 'short' }, { type: 'shutdown' }])).key, /^ERR .*not valid/);
});

test('no key in time: the reader gets the failure', async () => {
  assert.match((await runChild('worker', 200, [], { type: 'shutdown' })).key, /^ERR .*did not hand over/);
});

/** A channel for one process: `sent` records what it sent, and `listeningWhenSent` records whether a listener was attached then. */
function fakeChannel(): KeyChannel & { emitter: EventEmitter; sent: unknown[]; listeningWhenSent: boolean[] } {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  const listeningWhenSent: boolean[] = [];
  return {
    emitter,
    sent,
    listeningWhenSent,
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
    send: (message) => {
      sent.push(message);
      listeningWhenSent.push(emitter.listenerCount('message') > 0);
      return true;
    },
  };
}

test('a process asks for the key only once it listens for the answer', async () => {
  const channel = fakeChannel();
  const key = newMasterKey();
  const wait = waitForKey(channel, 2000);
  assert.deepEqual(channel.sent, [{ type: 'secret-key-request' }]);
  assert.deepEqual(channel.listeningWhenSent, [true], 'the request went out with its listener in place');
  channel.emitter.emit('message', keyMessage(key));
  assert.deepEqual(await wait, key);
});

test('a key that arrives after a delay still opens the wait: a slow start is not a failure', async () => {
  const channel = fakeChannel();
  const key = newMasterKey();
  const wait = waitForKey(channel, 2000);
  await new Promise((r) => setTimeout(r, 150));
  channel.emitter.emit('message', keyMessage(key));
  assert.deepEqual(await wait, key);
});

test('a real failure stays safe: no key in time rejects with the handover error, and no other key is made', async () => {
  const channel = fakeChannel();
  await assert.rejects(waitForKey(channel, 30), (err: unknown) => err instanceof MasterKeyError && /did not hand over/.test(err.message));
});

test('an invalid key is refused, not accepted', async () => {
  const channel = fakeChannel();
  const wait = waitForKey(channel, 2000);
  channel.emitter.emit('message', { type: 'secret-key', key: Buffer.from('too short').toString('base64') });
  await assert.rejects(wait, (err: unknown) => err instanceof MasterKeyError && /not valid/.test(err.message));
});

test('a launcher answers each child that asks with the key, and ignores its other messages', () => {
  const child = fakeChannel();
  const key = newMasterKey();
  answerKeyRequests(child, key);
  child.emitter.emit('message', { type: 'desktop-auth', token: 'x' });
  assert.deepEqual(child.sent, []);
  child.emitter.emit('message', { type: 'secret-key-request' });
  assert.deepEqual(child.sent, [keyMessage(key)]);
});

