import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { keyMessage } from './master-key';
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
      const giveUp = setTimeout(() => proc.kill('SIGKILL'), 20_000);
      proc.once('exit', () => clearTimeout(giveUp));
      proc.once('message', (m) => resolve(m as never));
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
