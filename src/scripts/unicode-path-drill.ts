// `npm run drill:unicode-paths` (after `npm run build`): the built-in Postgres under folders named
// in Hebrew, Chinese, Cyrillic, with accents, an emoji and spaces (src/local/pg-paths.ts).
//
// 1. The Postgres package is copied under a Unicode folder, as an install under a
//    Hebrew user folder has it, and a database is made, started, stopped and started
//    again in a data folder for each name.
// 2. The real launcher (sealed store, the key over IPC, migrations) starts with its
//    data folder under a Hebrew path.
// 3. Windows only: a folder whose short (8.3) name was taken away reaches Postgres through
//    this account's own junction (src/local/pg-links.ts, ADR 1076). A link folder Renaski
//    did not make, or one holding anything else, stops the start with the clear message
//    before anything is made; a re-pointed junction is put back. Only that folder's short
//    name is touched (`fsutil file setshortname`); no system setting is changed. The
//    same mechanism as a STANDARD account: scripts/windows-junction-probe/.
// Every folder is under a new temporary one, deleted at the end. Runs on any system;
// the short-path half only does something on Windows.
import { execFileSync, fork, spawnSync, type ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT } from '../app-root';
import { launcherEnv } from '../desktop-shell/policy';
import { platformPackage } from '../local/postgres-setup';
import { LocalDatabaseError, databaseAnswers, startLocalDatabase, windowsShortPath } from '../local/postgres';
import { linkFolderPath, samePathText, sidFromWhoami } from '../local/pg-links';
import { answerKeyRequests } from '../secrets/master-key';
import { newMasterKey } from '../secrets/seal';

const READY_MS = 240_000;
const say = (line: string): void => void process.stdout.write(`${line}\n`);
const windows = process.platform === 'win32';

/** The names under test, written by code point so this file stays ASCII. */
const NAMES: Record<string, string> = {
  english: 'Dana Levi QA',
  hebrew: String.fromCodePoint(0x05d1, 0x05d3, 0x05d9, 0x05e7, 0x05d4),
  chinese: `${String.fromCodePoint(0x6e2c, 0x8a66)} ${String.fromCodePoint(0x7528, 0x6236)}`,
  cyrillic: String.fromCodePoint(0x0422, 0x0435, 0x0441, 0x0442),
  accents: `J${String.fromCodePoint(0x00fc)}rgen ${String.fromCodePoint(0x00d1)}o${String.fromCodePoint(0x00f1)}o`,
  emoji: `qa ${String.fromCodePoint(0x1f600)}`,
};

function packageCopy(base: string): string {
  const pkg = platformPackage(process.platform, process.arch);
  assert.ok(pkg, `no built-in database for ${process.platform}-${process.arch}`);
  const from = path.resolve(path.dirname(require.resolve(pkg, { paths: [APP_ROOT] })), '..');
  const to = path.join(base, `Programs ${NAMES.hebrew} ${NAMES.chinese}`, 'postgres package');
  copyTree(from, to);
  assert.ok(fs.readdirSync(to).length > 0, `the copy left ${to} empty`);
  return to;
}

/**
 * A copy file by file. Not fs.cpSync: on Windows it left a folder with a
 * Hebrew and Chinese name empty and reported success (seen on the runner).
 */
function copyTree(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(a, b);
    else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(a), b);
    else fs.copyFileSync(a, b);
  }
}

async function startTwice(packageRoot: string, dataDir: string): Promise<void> {
  for (const round of ['first start', 'second start']) {
    const db = await startLocalDatabase(dataDir, undefined, { packageRoot });
    try {
      const { answers, where } = await databaseAnswers(db.url);
      assert.ok(answers, `${round}: nothing answers at ${where}`);
    } finally {
      await db.stop();
    }
  }
  assert.ok(fs.existsSync(path.join(dataDir, 'postgres', 'PG_VERSION')), 'the cluster is in the long-named folder');
}

function launch(dataDir: string, key: Buffer): { proc: ChildProcess; output: () => string; exit: Promise<number | null> } {
  const env = launcherEnv({ platform: process.platform, parent: process.env, profile: 'development', dataDir, secretStore: 'sealed' });
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = fork(path.join(APP_ROOT, 'dist', 'local', 'launcher.js'), ['start'], { cwd: APP_ROOT, env, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  answerKeyRequests(proc, key, 'launcher');
  let text = '';
  for (const s of [proc.stdout, proc.stderr]) s?.on('data', (c: Buffer) => (text += c.toString()));
  return { proc, output: () => text, exit: new Promise((resolve) => proc.once('exit', resolve)) };
}

/** Diagnostics only: the product's lookup in the environment the launcher gets, with and without its temp folder. */
async function launcherEnvLookup(dataDir: string): Promise<void> {
  fs.mkdirSync(dataDir, { recursive: true });
  const env = launcherEnv({ platform: process.platform, parent: process.env, profile: 'development', dataDir, secretStore: 'sealed' });
  const keys = Object.keys(env).sort().join(',');
  for (const made of [false, true]) {
    if (made) fs.mkdirSync(env.TEMP ?? path.join(dataDir, 'tmp'), { recursive: true });
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:RENASKI_SHORT_PATH_OF).ShortPath))'],
      { env: { ...env, RENASKI_SHORT_PATH_OF: dataDir }, windowsHide: true, timeout: 60_000 },
    );
    const out = Buffer.from(r.stdout?.toString('utf8').trim() ?? '', 'base64').toString('utf8');
    say(`    [diag] lookup in the launcher's environment (temp folder ${made ? 'made' : 'not made'}; keys ${keys}): exit ${r.status}; out=${printable(out)}; err=${printable(r.stderr?.toString('utf8').trim() ?? '').slice(0, 500)}`);
  }
}

async function launcherRound(dataDir: string): Promise<void> {
  fs.mkdirSync(path.join(dataDir, 'tmp'), { recursive: true });
  const run = launch(dataDir, newMasterKey());
  try {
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
  } finally {
    if (run.proc.exitCode === null) {
      fs.writeFileSync(path.join(dataDir, 'stop-requested'), '');
      assert.equal(await run.exit, 0, run.output());
    }
  }
}

/**
 * Diagnostics only, never product code: each way Windows can be asked for the
 * short path, side by side, with what each said in full. Text that is not ASCII
 * is shown as UTF-8 hex, so the log's own encoding cannot hide it.
 */
function diagnose(dir: string): void {
  const show = (label: string, r: ReturnType<typeof spawnSync>): void => {
    const out = r.stdout?.toString('utf8').trim() ?? '';
    const err = r.stderr?.toString('utf8').trim() ?? '';
    say(`    [diag] ${label}: exit ${r.status}${r.error ? ` (${r.error.message})` : ''}; out=${printable(out)}; err=${printable(err).slice(0, 600)}`);
  };
  const env = { ...process.env, RENASKI_DIAG_PATH: dir };
  const ps = (script: string): ReturnType<typeof spawnSync> =>
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, windowsHide: true, timeout: 60_000 });
  show('the path PowerShell reads from the environment (UTF-8 base64)', ps('[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:RENASKI_DIAG_PATH))'));
  say(`    [diag] the path Node sent (UTF-8 base64): ${Buffer.from(dir, 'utf8').toString('base64')}`);
  show('Scripting.FileSystemObject ShortPath', ps('(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:RENASKI_DIAG_PATH).ShortPath'));
  show(
    'GetShortPathNameW (P/Invoke)',
    ps(
      "Add-Type -Namespace D -Name K -MemberDefinition '[DllImport(\"kernel32.dll\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern uint GetShortPathNameW(string l, System.Text.StringBuilder s, uint n);'; " +
        '$b = New-Object System.Text.StringBuilder 1024; $n = [D.K]::GetShortPathNameW($env:RENASKI_DIAG_PATH, $b, 1024); ' +
        '"n=$n lastError=$([Runtime.InteropServices.Marshal]::GetLastWin32Error()) path=$($b.ToString())"',
    ),
  );
  // Node's own view of every level, names as code points, so the console cannot hide them.
  for (let at = dir, i = 0; i < 3; at = path.dirname(at), i += 1) {
    let listing = '';
    try {
      listing = fs.readdirSync(path.dirname(at)).map((n) => [...n].map((c) => c.codePointAt(0)!.toString(16)).join('.')).join(' | ');
    } catch (err) {
      listing = `unreadable (${(err as Error).message})`;
    }
    say(`    [diag] node: exists(${path.basename(at)})=${fs.existsSync(at)}; parent lists: ${listing.slice(0, 500)}`);
  }
  // The same lookup on a folder PowerShell makes itself, beside it: tells a Node-made folder from the API.
  show(
    'GetShortPathNameW on a folder PowerShell made beside it',
    ps(
      "Add-Type -Namespace D2 -Name K -MemberDefinition '[DllImport(\"kernel32.dll\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern uint GetShortPathNameW(string l, System.Text.StringBuilder s, uint n);'; " +
        '$p = Join-Path (Split-Path -Parent $env:RENASKI_DIAG_PATH) ("ps made " + [char]0x05D1 + [char]0x05D3); New-Item -ItemType Directory -Path $p -Force | Out-Null; ' +
        '$b = New-Object System.Text.StringBuilder 1024; $n = [D2.K]::GetShortPathNameW($p, $b, 1024); ' +
        '"exists=$(Test-Path -LiteralPath $p) n=$n lastError=$([Runtime.InteropServices.Marshal]::GetLastWin32Error()) path=$($b.ToString())"',
    ),
  );
  show('cmd for %~sI', spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${dir}") do @echo %~sI"`], { windowsHide: true, windowsVerbatimArguments: true, timeout: 60_000 }));
  for (const at of [path.dirname(dir), path.dirname(path.dirname(dir))]) {
    show(`dir /x of ${path.basename(at)}`, spawnSync('cmd.exe', ['/d', '/s', '/c', `"dir /x "${at}""`], { windowsHide: true, windowsVerbatimArguments: true, timeout: 60_000 }));
  }
}

const printable = (text: string): string => (/^[\x20-\x7e\r\n\t]*$/.test(text) ? text.replace(/\s+/g, ' ') : `hex:${Buffer.from(text, 'utf8').toString('hex').slice(0, 400)}`);

/** This account's link folder (ADR 1076), as the product names it. */
function linkFolderOfThisAccount(): string {
  const sid = sidFromWhoami(execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'latin1' }));
  const folder = sid === null ? null : linkFolderPath(process.env.PROGRAMDATA, sid);
  assert.ok(folder, 'no link folder path for this account');
  return folder;
}

/** Takes the link folder away the way the uninstaller does: links as links, then the empty folder. Anything else stops the drill. */
function clearLinkFolder(folder: string): void {
  if (!fs.existsSync(folder)) return;
  for (const name of fs.readdirSync(folder)) {
    const entry = path.join(folder, name);
    if (fs.lstatSync(entry).isSymbolicLink()) fs.rmdirSync(entry);
    else fs.rmSync(entry);
  }
  fs.rmdirSync(folder);
}

const refusedCleanly = (err: unknown): boolean => {
  assert.ok(err instanceof LocalDatabaseError, String(err));
  assert.match(err.message, /Nothing was created or changed/);
  return true;
};

/**
 * A data folder with no short name reaches Postgres through this account's
 * junction (ADR 1076): refused while the link folder is not one Renaski made,
 * made and used when it is, a link someone re-pointed is put back, and an
 * entry Renaski did not make stops the start.
 */
async function junctionRound(bare: string, packageRoot: string): Promise<void> {
  const folder = linkFolderOfThisAccount();
  clearLinkFolder(folder);
  try {
    // A folder with ProgramData's inherited permissions, as anyone could have made it.
    fs.mkdirSync(folder);
    await assert.rejects(startLocalDatabase(bare, undefined, { packageRoot }), refusedCleanly);
    assert.ok(!fs.existsSync(path.join(bare, 'postgres')) && !fs.existsSync(path.join(bare, 'db.json')), 'something was made before the stop');
    assert.deepEqual(fs.readdirSync(folder), [], 'the untrusted folder was changed');
    say('ok  a link folder Renaski did not make: refused with the clear message, nothing made, the folder untouched');
    fs.rmdirSync(folder);

    await startTwice(packageRoot, bare);
    const dataLink = path.join(folder, 'data');
    assert.ok(fs.lstatSync(dataLink).isSymbolicLink() && samePathText(fs.readlinkSync(dataLink), bare), 'the data junction does not lead to the data folder');
    say('ok  no short name: made, started, stopped, started again through this account\'s junction; the cluster is in the Unicode folder');

    const decoy = path.join(path.dirname(bare), 'decoy');
    fs.mkdirSync(decoy, { recursive: true });
    fs.rmdirSync(dataLink);
    fs.symlinkSync(decoy, dataLink, 'junction');
    await startTwice(packageRoot, bare);
    assert.ok(samePathText(fs.readlinkSync(dataLink), bare) && fs.readdirSync(decoy).length === 0, 'a re-pointed junction was used');
    say('ok  a junction re-pointed elsewhere is put back before use; nothing went to the other folder');

    fs.writeFileSync(path.join(folder, 'planted.dll'), '');
    await assert.rejects(startLocalDatabase(bare, undefined, { packageRoot }), refusedCleanly);
    assert.ok(fs.existsSync(path.join(folder, 'planted.dll')), 'a file Renaski did not make was removed');
    say('ok  an entry Renaski did not make in its link folder stops the start, untouched');
  } finally {
    clearLinkFolder(folder);
  }
  assert.ok(fs.existsSync(path.join(bare, 'postgres', 'PG_VERSION')), 'taking the links away touched the data');
  say('ok  the links taken away as the uninstaller does: the data is untouched');
}

/** Takes the short name away from this one folder; false when Windows would not. */
function dropShortName(dir: string): boolean {
  try {
    execFileSync('fsutil.exe', ['file', 'setshortname', dir, ''], { stdio: 'pipe', windowsHide: true });
    return true;
  } catch (err) {
    say(`    fsutil said: ${(err as { stdout?: Buffer }).stdout?.toString().trim() ?? String(err)}`);
    return false;
  }
}

async function main(): Promise<void> {
  const root = windows ? (process.env.LOCALAPPDATA ?? os.tmpdir()) : os.tmpdir();
  const base = fs.mkdtempSync(path.join(fs.realpathSync(root), 'renaski-unicode-drill-'));
  try {
    if (windows) {
      const drive = path.parse(base).root.replace(/\\$/, '');
      say(`    8.3 names on ${drive}: ${execFileSync('fsutil.exe', ['8dot3name', 'query', drive], { encoding: 'utf8' }).trim().replace(/\s+/g, ' ')}`);
    }
    const packageRoot = packageCopy(base);
    say('ok  the Postgres package copied under a folder named in Hebrew and Chinese');
    if (windows) {
      // What Windows answers for the package's folder, so a refusal below explains itself.
      const probe = await windowsShortPath(packageRoot);
      say(`    short path of the package folder (product resolver): ${probe.path ?? `none (${probe.error ?? 'no reason given'})`}`);
      diagnose(packageRoot);
    }
    // Every name is tried, so one run shows them all; any failure still fails the drill.
    const failed: string[] = [];
    for (const [label, name] of Object.entries(NAMES)) {
      const t0 = Date.now();
      try {
        await startTwice(packageRoot, path.join(base, name, 'Renaski Desktop'));
        say(`ok  ${label}: made, started, stopped, started again, stopped (${Math.round((Date.now() - t0) / 1000)} s)`);
      } catch (err) {
        failed.push(label);
        say(`FAIL ${label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    assert.deepEqual(failed, [], `failed: ${failed.join(', ')}`);

    if (windows) await launcherEnvLookup(path.join(base, `env check ${NAMES.hebrew} ${NAMES.accents}`, 'Renaski Desktop Dev'));
    await launcherRound(path.join(base, `${NAMES.hebrew} ${NAMES.accents}`, 'Renaski Desktop Dev'));
    say('ok  the real launcher started (migrations included) and stopped with its data under a Hebrew path');

    if (windows) {
      const bare = path.join(base, `no short ${NAMES.hebrew}`, 'Renaski Desktop');
      fs.mkdirSync(bare, { recursive: true });
      // On a disk that makes no short names (the standard-account run) there is none to take away.
      const before = (await windowsShortPath(path.dirname(bare))).path;
      const hasShort = before !== null && /^[\x20-\x7e]*$/.test(before);
      assert.ok(!hasShort || dropShortName(path.dirname(bare)), 'Windows would not take the test folder short name away, so the case was not exercised');
      await junctionRound(bare, packageRoot);
    } else {
      say('--  no short-name case outside Windows');
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`unicode-path drill FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
