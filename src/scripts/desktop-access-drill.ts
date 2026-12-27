// `npm run drill:desktop` (after `npm run build`): the desktop access guard
// against real processes (ADR 1064, P1-2). It starts the built launcher in
// desktop mode, as the desktop app will, in throwaway folders with a made-up
// home and the secret store the app uses there (a file store, or on Windows the
// sealed store, whose key this drill hands over as the app does), and attacks the dashboard it brings up: no
// cookie, a wrong one, another launch's, a rebinding Host, a foreign Origin, a
// proxy header, a WebSocket upgrade, another interface. Then it restarts the
// launch and starts the other profile beside it, checks the token turned over
// and no token opens the other's door, and looks for the token where it must
// never be: the terminal, a log file, a process's command line.
//
// Synthetic only: no data, no key, no network but 127.0.0.1. Exit 0 when
// every check held, 1 when one did not.

import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DESKTOP_COOKIE, newDesktopToken } from '../web/desktop-access';
import { answerKeyRequests } from '../secrets/master-key';
import { newMasterKey } from '../secrets/seal';

const ROOT = path.resolve(__dirname, '..', '..');
const LAUNCHER = path.join(ROOT, 'dist', 'local', 'launcher.js');
const READY_TIMEOUT_MS = 240_000;
/**
 * A Windows desktop process keeps no secret unprotected: desktop mode there refuses any store but the sealed one
 * (desktop-mode.ts), and its key comes from the app over IPC. Elsewhere the app's file store, as before.
 */
const SEALED = process.platform === 'win32';
/** One protection key per profile, made here and kept in memory, so a restart opens what the first launch sealed. */
const profileKeys = { development: newMasterKey(), production: newMasterKey() };
const STOP_TIMEOUT_MS = 120_000;

interface Launch {
  child: ChildProcess;
  url: string;
  port: number;
  token: string;
  output: () => string;
  dataDir: string;
}

const results: { check: string; ok: boolean }[] = [];
function check(name: string, ok: boolean): void {
  results.push({ check: name, ok });
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${name}\n`);
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-desktop-drill-'));
const home = path.join(sandbox, 'home');
fs.mkdirSync(home);

/** Starts the built launcher the way the desktop app will: forked, IPC open, nothing on its command line but `start`. */
function launch(profile: 'development' | 'production'): Promise<Launch> {
  const name = profile === 'production' ? 'Renaski Desktop' : 'Renaski Desktop Dev';
  const dataDir = path.join(sandbox, profile, name);
  let out = '';
  const child = fork(LAUNCHER, ['start'], {
    cwd: sandbox,
    // The environment is built here: nothing of the developer's shell is passed on.
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ...(process.platform === 'win32' && { USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), SystemRoot: process.env.SYSTEMROOT }),
      APPLYPACK_DESKTOP: '1',
      APPLYPACK_DESKTOP_PROFILE: profile,
      APPLYPACK_DATA_DIR: dataDir,
      APPLYPACK_SECRET_STORE: SEALED ? 'sealed' : 'file',
      APPLYPACK_SNAPSHOTS: '0',
      APPLYPACK_NO_OPEN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout?.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (out += chunk.toString()));
  if (SEALED) answerKeyRequests(child, profileKeys[profile], 'launcher');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${profile} did not become ready:\n${out}`)), READY_TIMEOUT_MS);
    child.on('message', (message: { type?: string; url?: string; token?: string }) => {
      if (message.type !== 'desktop-ready' || !message.url || !message.token) return;
      clearTimeout(timer);
      resolve({ child, url: message.url, port: Number(new URL(message.url).port), token: message.token, output: () => out, dataDir });
    });
    // 'close', not 'exit': it comes once the output pipes are drained, so the launcher's own reason is in the error.
    child.on('close', (code) => {
      clearTimeout(timer);
      reject(new Error(`${profile} exited (${code}) before it was ready:\n${out}`));
    });
  });
}

function stop(run: Launch): Promise<void> {
  fs.writeFileSync(path.join(run.dataDir, 'stop-requested'), '');
  return new Promise((resolve, reject) => {
    if (run.child.exitCode !== null) return resolve();
    const timer = setTimeout(() => reject(new Error('the launcher did not stop')), STOP_TIMEOUT_MS);
    run.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** One raw request: any Host, any header, no client-side rules. Resolves with the status, or 0 when the connection was dropped. */
function request(port: number, opts: { host?: string; path?: string; method?: string; headers?: Record<string, string>; address?: string }): Promise<number> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: opts.address ?? '127.0.0.1',
        port,
        path: opts.path ?? '/health',
        method: opts.method ?? 'GET',
        headers: { host: opts.host ?? `127.0.0.1:${port}`, ...opts.headers },
        setHost: false,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 101);
    });
    req.on('error', () => resolve(0));
    req.setTimeout(10_000, () => req.destroy());
    req.end();
  });
}

const cookie = (token: string) => ({ cookie: `${DESKTOP_COOKIE}=${token}` });

function refusesOtherInterface(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '::1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });
}

/** Whether any process's command line on this machine carries the token (POSIX `ps`; Windows is not asked). */
function tokenInCommandLines(token: string): boolean | null {
  if (process.platform === 'win32') return null;
  return execFileSync('ps', ['-ax', '-o', 'command'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).includes(token);
}

function tokenInFiles(dir: string, token: string): boolean {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.parentPath.includes(`${path.sep}postgres${path.sep}base`)) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (fs.statSync(file).size > 50 * 1024 * 1024) continue;
    if (fs.readFileSync(file).includes(token)) return true;
  }
  return false;
}

async function attack(run: Launch, label: string): Promise<void> {
  const { port, token } = run;
  check(`${label}: listens on 127.0.0.1 only (::1 refused)`, await refusesOtherInterface(port));
  check(`${label}: the right cookie is let in`, (await request(port, { headers: cookie(token) })) === 200);
  check(`${label}: a static file with the cookie`, (await request(port, { path: '/static/tailwind.css', headers: cookie(token) })) === 200);
  check(`${label}: no cookie → 401 (health)`, (await request(port, {})) === 401);
  check(`${label}: no cookie → 401 (static file)`, (await request(port, { path: '/static/tailwind.css' })) === 401);
  check(`${label}: no cookie → 401 (a page)`, (await request(port, { path: '/' })) === 401);
  check(`${label}: no cookie → 401 (a write)`, (await request(port, { path: '/settings/locale', method: 'POST' })) === 401);
  check(`${label}: wrong token → 401`, (await request(port, { headers: cookie(newDesktopToken()) })) === 401);
  check(`${label}: malformed token → 401`, (await request(port, { headers: { cookie: `${DESKTOP_COOKIE}=x` } })) === 401);
  check(`${label}: token in the URL only → 401`, (await request(port, { path: `/health?${DESKTOP_COOKIE}=${token}` })) === 401);
  check(`${label}: rebinding Host (evil.example) → 421`, (await request(port, { host: `evil.example:${port}`, headers: cookie(token) })) === 421);
  check(`${label}: Host localhost → 421`, (await request(port, { host: `localhost:${port}`, headers: cookie(token) })) === 421);
  check(`${label}: foreign Origin → 403`, (await request(port, { headers: { ...cookie(token), origin: 'http://evil.example' } })) === 403);
  check(`${label}: forwarded Host → 403`, (await request(port, { headers: { ...cookie(token), 'x-forwarded-host': `127.0.0.1:${port}` } })) === 403);
  const upgrade = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'c3ludGhldGljLWtleS0xMjM0NQ==' };
  for (const [what, headers] of [['without a cookie', upgrade], ['with the cookie', { ...upgrade, ...cookie(token) }]] as const) {
    const status = await request(port, { path: '/', headers });
    check(`${label}: WebSocket upgrade ${what} refused (no 101)`, status !== 101 && status !== 200);
  }
}

async function main(): Promise<void> {
  if (!fs.existsSync(LAUNCHER)) throw new Error('run npm run build first');
  // A program already on the legacy port does not matter: desktop mode takes whatever port the system hands it.
  const squatter = net.createServer().listen(4747, '127.0.0.1');
  await new Promise((r) => squatter.once('listening', r).once('error', r));

  const first = await launch('development');
  check('the dashboard came up while another program held 4747', first.port !== 4747);
  await attack(first, 'development #1');
  check('the token is not in the launcher output', !first.output().includes(first.token));
  const inArgs = tokenInCommandLines(first.token);
  if (inArgs !== null) check('the token is on no command line', !inArgs);

  await stop(first);
  check('after stop the port is closed', (await request(first.port, { headers: cookie(first.token) })) === 0);
  check('the token is in no file the launch left (logs, db.json)', !tokenInFiles(first.dataDir, first.token));

  const second = await launch('development');
  check('a restart makes a new token', second.token !== first.token);
  check('the old token opens nothing after a restart', (await request(second.port, { headers: cookie(first.token) })) === 401);

  const prod = await launch('production');
  check('production has its own token', prod.token !== second.token);
  check('development’s token opens nothing in production', (await request(prod.port, { headers: cookie(second.token) })) === 401);
  check('production’s token opens nothing in development', (await request(second.port, { headers: cookie(prod.token) })) === 401);
  await attack(prod, 'production');

  await Promise.all([stop(second), stop(prod)]);
  squatter.close();
}

main()
  .catch((err: unknown) => {
    check(`drill ran to the end (${err instanceof Error ? err.message.split('\n')[0] : String(err)})`, false);
    // The rest of the message is the launcher's own output: what a failed start said.
    if (err instanceof Error) process.stderr.write(`${err.message}\n`);
  })
  .finally(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    process.stdout.write(`\n${results.length - failed}/${results.length} checks held.\n`);
    process.exit(failed === 0 ? 0 : 1);
  });
