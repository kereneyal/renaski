// `npm run drill:sealed` (after `npm run build`): the sealed profile end to end, on a throwaway folder.
//
// Starts the built launcher the way the Windows shell does (sealed store, the
// key over IPC), with the real Postgres, and then reads every file of the
// profile for the database password and the key. Then: the same key opens it
// again, another key and no key do not, and neither changes a byte of it.
// Runs on any system: what is Windows' own (DPAPI) is the one part not here.
import { fork, type ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT } from '../app-root';
import { launcherEnv } from '../desktop-shell/policy';
import { openDbState } from '../local/db-state';
import { answerKeyRequests } from '../secrets/master-key';
import { newMasterKey } from '../secrets/seal';

const READY_MS = 240_000;
const say = (line: string): void => void process.stdout.write(`${line}\n`);

interface Run {
  proc: ChildProcess;
  output: () => string;
  exit: Promise<number | null>;
}

function start(dataDir: string, key: Buffer | null): Run {
  const env = launcherEnv({ platform: process.platform, parent: process.env, profile: 'development', dataDir, secretStore: 'sealed' });
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = fork(path.join(APP_ROOT, 'dist', 'local', 'launcher.js'), ['start'], { cwd: APP_ROOT, env, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  // As the desktop app does: the launcher's request is answered with the key, or with the fact that there is none.
  answerKeyRequests(proc, key ?? undefined, 'launcher');
  let text = '';
  for (const s of [proc.stdout, proc.stderr]) s?.on('data', (c: Buffer) => (text += c.toString()));
  return { proc, output: () => text, exit: new Promise((resolve) => proc.once('exit', resolve)) };
}

async function ready(run: Run): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`not ready in time:\n${run.output()}`)), READY_MS);
    run.proc.on('message', (m) => {
      if ((m as { type?: unknown }).type !== 'desktop-ready') return;
      clearTimeout(timer);
      resolve();
    });
    void run.exit.then((code) => {
      clearTimeout(timer);
      reject(new Error(`the launcher left (exit ${code}):\n${run.output()}`));
    });
  });
}

async function stop(run: Run, dataDir: string): Promise<void> {
  fs.writeFileSync(path.join(dataDir, 'stop-requested'), '');
  assert.equal(await run.exit, 0, run.output());
}

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));
}

function assertNowhere(dir: string, secrets: Record<string, string>): number {
  const all = files(dir);
  for (const file of all) {
    let data: Buffer;
    try {
      data = fs.readFileSync(file);
    } catch {
      continue; // a file the running server just replaced, or on Windows holds exclusively; the stopped scan reads them all
    }
    for (const [name, value] of Object.entries(secrets)) assert.ok(!data.includes(value), `${name} is in the clear in ${path.relative(dir, file)}`);
  }
  return all.length;
}

const digest = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'renaski-sealed-'));
  const dataDir = path.join(base, 'Renaski Desktop Dev');
  fs.mkdirSync(path.join(dataDir, 'tmp'), { recursive: true });
  const live: Run[] = [];
  const launch = (key: Buffer | null): Run => {
    const run = start(dataDir, key);
    live.push(run);
    return run;
  };
  try {
    const key = newMasterKey();
    const first = launch(key);
    await ready(first);
    const stateFile = path.join(dataDir, 'db.json');
    const state = openDbState(fs.readFileSync(stateFile, 'utf8'), key);
    assert.ok(state, 'db.json is sealed and opens with the key');
    const secrets = { 'the database password': state.password, 'the key (base64)': key.toString('base64'), 'the key (hex)': key.toString('hex') };
    say(`ok  first start: ${assertNowhere(dataDir, secrets)} files read while it runs, none holds the password or the key`);
    for (const value of Object.values(secrets)) assert.ok(!first.output().includes(value), 'the launcher printed a secret');
    await stop(first, dataDir);
    assertNowhere(dataDir, secrets);
    assert.ok(!fs.existsSync(path.join(dataDir, 'secrets.json')), 'no unprotected store was made');
    say('ok  stopped through the stop file; the same is true of every file left');

    const second = launch(key);
    await ready(second);
    await stop(second, dataDir);
    assertNowhere(dataDir, secrets);
    const snapshots = path.join(dataDir, 'snapshots');
    assert.ok(fs.existsSync(snapshots) && fs.readdirSync(snapshots).length > 0, `the daily encrypted copy was made:\n${second.output()}`);
    assert.ok(fs.existsSync(path.join(dataDir, 'secrets.sealed.json')), 'its key is in the sealed store');
    say('ok  second start with the same key, with the encrypted daily copy');

    const before = [digest(stateFile), digest(path.join(dataDir, 'secrets.sealed.json'))];
    const wrong = launch(newMasterKey());
    assert.notEqual(await wrong.exit, 0);
    assert.match(wrong.output(), /does not open/);
    const none = launch(null);
    assert.notEqual(await none.exit, 0);
    assert.match(none.output(), /protection key/);
    assert.deepEqual([digest(stateFile), digest(path.join(dataDir, 'secrets.sealed.json'))], before);
    say('ok  another key, and no key: refused, nothing changed');
  } finally {
    for (const run of live) if (run.proc.exitCode === null) {
      fs.writeFileSync(path.join(dataDir, 'stop-requested'), '');
      await run.exit;
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`sealed drill FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
