// `npm run desktop:smoke:win -- --app <win-unpacked or installed folder>`: the
// real app on Windows x64, in a made-up local data folder. It starts, its
// database and dashboard come up, nothing secret is on disk in the clear, the
// installer's stop file closes it whole, and it starts again on the same data.
// Passing here is not acceptance: that is a clean Windows 11 x64 (docs/windows.md).
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error('Not performed: this runs on Windows x64 only.');
  process.exit(2);
}
const at = process.argv.indexOf('--app');
const app = at > 0 ? path.resolve(process.argv[at + 1] ?? '') : '';
const exe = path.join(app, 'Renaski.exe');
if (!app || !fs.existsSync(exe)) {
  console.error('--app must name the folder that holds Renaski.exe');
  process.exit(2);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, seconds, probe) {
  for (let i = 0; i < seconds; i++) {
    if (await probe()) return;
    await wait(1000);
  }
  throw new Error(`not in ${seconds} s: ${what}`);
}
const running = () =>
  Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:SMOKE_APP + '\\', 'OrdinalIgnoreCase') }).Count"], { encoding: 'utf8', env: { ...process.env, SMOKE_APP: app } }).trim());

const local = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-smoke-'));
const data = path.join(local, 'Renaski Desktop');
const stopFile = path.join(data, 'stop-requested');
const log = () => (fs.existsSync(path.join(data, 'logs', 'desktop.log')) ? fs.readFileSync(path.join(data, 'logs', 'desktop.log'), 'utf8') : '');
const starts = () => (log().match(/Renaski is running/g) ?? []).length;

let failed = false;
let child = null;
try {
  assert.equal(running(), 0, 'Renaski already runs from this folder: close it first');
  for (const round of [1, 2]) {
    child = spawn(exe, [], { env: { ...process.env, LOCALAPPDATA: local }, stdio: 'ignore' });
    await until(`start ${round}`, 240, () => {
      assert.equal(child.exitCode, null, `Renaski left while starting:\n${log()}`);
      return starts() === round;
    });
    const state = JSON.parse(fs.readFileSync(path.join(data, 'db.json'), 'utf8'));
    assert.equal(state.format, 'renaski-sealed-db/1', 'the database password is sealed');
    assert.match(state.password, /^v1\./);
    assert.ok(fs.existsSync(path.join(data, 'secret-key.json')), 'the wrapped key is there');
    for (const name of ['secrets.json', 'initdb-password']) assert.ok(!fs.existsSync(path.join(data, name)), `${name} must not exist`);
    assert.doesNotMatch(log(), /postgres(?:ql)?:\/\/[^\s:]+:[^\s@]+@/);
    fs.writeFileSync(stopFile, '');
    await until('a whole stop through the stop file', 120, () => running() === 0);
    assert.ok(!fs.existsSync(path.join(data, 'postgres', 'postmaster.pid')), 'Postgres stopped cleanly');
    console.log(`ok  round ${round}: started, sealed, stopped whole`);
  }
} catch (err) {
  failed = true;
  console.error(`smoke FAILED: ${err instanceof Error ? err.message : err}`);
  if (child && child.exitCode === null) {
    fs.writeFileSync(stopFile, '');
    await until('the stop after a failure', 120, () => running() === 0).catch(() => console.error(`Renaski still runs (pid ${child.pid}); its data is in ${local}`));
  }
}
if (!failed) fs.rmSync(local, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
else console.error(`the test data is kept in ${local}`);
process.exit(failed ? 1 : 0);
