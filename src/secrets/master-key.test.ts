import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { KEY_REPLY_GUARD_MS, KeyNoReplyError, MasterKeyError, answerKeyRequests, waitForKey, type KeyChannel } from './master-key';
import { isLauncherMessage } from '../local/supervise';
import { newMasterKey } from './seal';

/*
 * The handoff over a real channel: a process asks for the key right after it starts, the launcher answers at once,
 * and the answer arrives even when the process's own event loop is busy for a while. Neither the arguments nor the
 * environment ever hold the key.
 */

const CHILD = `
const { armMasterKey, masterKey } = require(${JSON.stringify(path.join(__dirname, 'master-key.ts'))});
const { receiveDesktopToken, onLauncherStop } = require(${JSON.stringify(path.join(__dirname, '..', 'local', 'child.ts'))});
const blockMs = Number(process.argv[2]);
const role = process.argv[3];
armMasterKey();
// A busy event loop during start-up, as on a slow Windows machine: the request is already out, its answer waits.
const until = Date.now() + blockMs;
while (Date.now() < until) { /* busy */ }
(async () => {
  const token = role === 'dashboard' ? await receiveDesktopToken(5000) : null;
  const key = await masterKey().then((k) => k.toString('base64'), (e) => 'ERR ' + e.message);
  await new Promise((r) => setTimeout(r, 300));
  onLauncherStop((why) => { process.send({ key, token, why, leaked: JSON.stringify([process.argv, process.env]).includes(key) }, () => process.exit(0)); });
})();
`;

interface ChildReport { key: string; token: string | null; why: string; leaked: boolean }

/**
 * Starts the child, and answers it the way the launcher does: over the child's own channel, with the key this launcher
 * holds, or with a refusal when it holds none. Pushes in `messages` are sent right after the start.
 */
async function runChild(role: string, blockMs: number, key: Buffer | undefined, messages: object[] = [], late?: object): Promise<ChildReport> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-key-'));
  const file = path.join(dir, 'child.cjs');
  fs.writeFileSync(file, CHILD);
  try {
    return await new Promise((resolve, reject) => {
      const proc = fork(file, [String(blockMs), role], { execArgv: ['--require', require.resolve('tsx/cjs')] });
      answerKeyRequests(proc as unknown as KeyChannel, key, role);
      for (const m of messages) proc.send(m);
      if (late) setTimeout(() => proc.send(late), 2500);
      const giveUp = setTimeout(() => proc.kill('SIGKILL'), 20_000);
      proc.once('exit', () => clearTimeout(giveUp));
      proc.on('message', (m) => {
        // The child's own requests are answered above; only its report ends the run.
        if (isLauncherMessage(m, 'secret-key-request')) return;
        resolve(m as ChildReport);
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
  const got = await runChild('dashboard', 0, key, [{ type: 'desktop-auth', token: 'synthetic-token' }], { type: 'shutdown' });
  assert.deepEqual(got, { key: key.toString('base64'), token: 'synthetic-token', why: 'launcher', leaked: false });
});

test('a server child that asks right after launch gets the key with no timeout, though its loop is busy for 3 seconds', async () => {
  const key = newMasterKey();
  const started = Date.now();
  const got = await runChild('worker', 3000, key, [], { type: 'shutdown' });
  assert.equal(got.key, key.toString('base64'));
  assert.equal(got.leaked, false);
  assert.ok(Date.now() - started >= 3000, 'the wait really spanned the busy loop');
});

test('a launcher with no key says so, and the child fails at once with the clear error', async () => {
  const got = await runChild('worker', 0, undefined, [], { type: 'shutdown' });
  assert.match(got.key, /^ERR the Renaski app did not hand over the protection key$/);
});

test('a key that is not one is a failure the reader gets', async () => {
  const got = await runChild('worker', 0, undefined, [{ type: 'secret-key', key: 'short' }], { type: 'shutdown' });
  assert.match(got.key, /^ERR .*not valid/);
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

test('a process asks for the key only once it listens, and names its request', async () => {
  const channel = fakeChannel();
  const key = newMasterKey();
  const wait = waitForKey(channel);
  assert.equal(channel.sent.length, 1);
  const request = channel.sent[0] as { type: string; requestId: string };
  assert.equal(request.type, 'secret-key-request');
  assert.match(request.requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(channel.listeningWhenSent, [true], 'the request went out with its listener in place');
  channel.emitter.emit('message', { type: 'secret-key', requestId: request.requestId, key: key.toString('base64') });
  assert.deepEqual(await wait, key);
});

test('a reply for another request is ignored: only the reply with this request id ends the wait', async () => {
  const channel = fakeChannel();
  const key = newMasterKey();
  const other = newMasterKey();
  const wait = waitForKey(channel);
  const { requestId } = channel.sent[0] as { requestId: string };
  channel.emitter.emit('message', { type: 'secret-key', requestId: 'some-other-request', key: other.toString('base64') });
  channel.emitter.emit('message', { type: 'secret-key', requestId, key: key.toString('base64') });
  assert.deepEqual(await wait, key);
});

test('a refusal with the request id fails the wait with the clear error', async () => {
  const channel = fakeChannel();
  const wait = waitForKey(channel);
  const { requestId } = channel.sent[0] as { requestId: string };
  channel.emitter.emit('message', { type: 'secret-key', requestId, refused: 'no protection key' });
  await assert.rejects(wait, (err: unknown) => err instanceof MasterKeyError && err.message === 'the Renaski app did not hand over the protection key');
});

test('the launcher closing the channel ends the wait, with its own clear error', async () => {
  const channel = fakeChannel();
  const wait = waitForKey(channel);
  channel.emitter.emit('disconnect');
  await assert.rejects(wait, (err: unknown) => err instanceof MasterKeyError && /stopped before/.test(err.message));
});

test('an invalid key is refused, not accepted', async () => {
  const channel = fakeChannel();
  const wait = waitForKey(channel);
  const { requestId } = channel.sent[0] as { requestId: string };
  channel.emitter.emit('message', { type: 'secret-key', requestId, key: Buffer.from('too short').toString('base64') });
  await assert.rejects(wait, (err: unknown) => err instanceof MasterKeyError && /not valid/.test(err.message));
});

test('a launcher answers each request with its own id and the key, ignores its other messages, and refuses when it has no key', () => {
  const child = fakeChannel();
  const key = newMasterKey();
  answerKeyRequests(child, key, 'test');
  child.emitter.emit('message', { type: 'desktop-auth', token: 'x' });
  child.emitter.emit('message', { type: 'secret-key-request' });
  assert.deepEqual(child.sent, [], 'a request without an id is not answered');
  child.emitter.emit('message', { type: 'secret-key-request', requestId: 'abc' });
  assert.deepEqual(child.sent, [{ type: 'secret-key', requestId: 'abc', key: key.toString('base64') }]);

  const none = fakeChannel();
  answerKeyRequests(none, undefined, 'test');
  none.emitter.emit('message', { type: 'secret-key-request', requestId: 'def' });
  assert.deepEqual(none.sent, [{ type: 'secret-key', requestId: 'def', refused: 'no protection key' }]);
});

test('a launcher that stays connected but never answers ends the wait with a coded error, after the guard', async () => {
  assert.equal(KEY_REPLY_GUARD_MS, 60_000);
  const channel = fakeChannel();
  const started = Date.now();
  const wait = waitForKey(channel, 80);
  await assert.rejects(wait, (err: unknown) => err instanceof KeyNoReplyError && err.code === 'KEY-NO-REPLY' && err.message.includes('did not answer'));
  assert.ok(Date.now() - started >= 75, 'it waited the whole guard, not less');
});

test('a reply that arrives inside the guard still wins, and the guard does not fire afterwards', async () => {
  const channel = fakeChannel();
  const key = newMasterKey();
  const wait = waitForKey(channel, 200);
  const { requestId } = channel.sent[0] as { requestId: string };
  channel.emitter.emit('message', { type: 'secret-key', requestId, key: key.toString('base64') });
  assert.deepEqual(await wait, key);
  await new Promise((r) => setTimeout(r, 260));
});
