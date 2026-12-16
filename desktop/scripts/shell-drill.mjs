// The desktop shell, driven for real (ADR 1064, P1-3 and P1-4). It launches the
// Electron app through Playwright's Electron driver in throwaway folders, with
// a made-up home and the file secret store, and checks the window, the cookie,
// what the page may reach, a second launch, a dashboard restart, a normal quit
// and a killed shell. Synthetic only: nothing but 127.0.0.1 is reached, outside
// links are recorded instead of opened (RENASKI_DESKTOP_QA=1, which only a QA
// build honours). Exit 0 when every check held.
//
//   npm run drill                                   the shell from the repository (development profile)
//   RENASKI_DRILL_APP=<Renaski.app> [RENASKI_DRILL_ARCH=x64] node scripts/shell-drill.mjs
//                                                   a packaged build, copied read-only into the sandbox first
//
// The packaged run adds what only a package can show: the .app is read-only
// while it runs and unchanged after; no node, npm or npx is on PATH; the app
// runs as the architecture asked for; a legacy folder made up under the home
// folder is not touched; nothing is made in the home folder outside the
// profile's own; every socket the app's processes hold is on loopback.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const DESKTOP = path.resolve(import.meta.dirname, '..');
const READY_MS = 240_000;
const PACKAGED = process.env.RENASKI_DRILL_APP?.trim() || '';
const EXPECT_ARCH = process.env.RENASKI_DRILL_ARCH?.trim() || process.arch;
const PROFILE_NAME = PACKAGED ? 'Renaski Desktop' : 'Renaski Desktop Dev';
// The channel the packaged app was built for, as its own package.json says (desktop-shell/policy.ts:shellChannel): a
// release honours none of the QA-only variables, so its only isolation is the made-up HOME below (DR-RC2).
const RELEASE = Boolean(PACKAGED) && JSON.parse(fs.readFileSync(path.join(PACKAGED, 'Contents', 'Resources', 'app', 'package.json'), 'utf8')).renaskiDesktop?.channel !== 'local-qa';
const REPO = path.resolve(DESKTOP, '..');
/** The approved application icon (ADR 1064, icon addendum): its digests, for the icon checks. */
const ICON_RECORD = JSON.parse(fs.readFileSync(path.join(REPO, 'desktop', 'icon', 'icon.json'), 'utf8'));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-shell-drill-'));
const home = path.join(sandbox, 'home');
fs.mkdirSync(home);
// Where a QA build is told to keep its profile; a release ignores it and keeps it under the made-up home instead.
const qaDataDir = path.join(sandbox, PROFILE_NAME);
const dataDir = RELEASE ? path.join(home, 'Library', 'Application Support', PROFILE_NAME) : qaDataDir;
// A folder made up to stand where the legacy install keeps its data: it must come out of the run as it went in.
const legacyDir = path.join(home, 'Library', 'Application Support', 'Renaski');
fs.mkdirSync(legacyDir, { recursive: true });
fs.writeFileSync(path.join(legacyDir, 'synthetic-marker'), 'not real data');
const legacyBefore = fs.readdirSync(legacyDir).join(',');
const homeBefore = fs.readdirSync(home).sort().join(',');

process.stdout.write(`      channel: ${PACKAGED ? (RELEASE ? 'release' : 'local-qa') : 'repository (local-qa)'}\n`);

const results = [];
function check(name, ok) {
  results.push({ name, ok: Boolean(ok) });
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${name}\n`);
}

/** Every file's hash and every link's target under a folder: what a run must leave as it found it. */
function hashTree(root) {
  const out = new Map();
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out.set(name, `link:${fs.readlinkSync(full)}`);
      else if (entry.isDirectory()) visit(full, name);
      else out.set(name, createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
    }
  };
  visit(root, '');
  return out;
}

// --- what is launched --------------------------------------------------------

let executable;
let args;
let appCopy = '';
let appBefore = null;
if (PACKAGED) {
  // The app is run from a copy that nothing may write to: a write inside the app would fail here, and the hashes below say none was tried.
  appCopy = path.join(sandbox, 'ro', 'Renaski.app');
  fs.mkdirSync(path.dirname(appCopy));
  execFileSync('ditto', [PACKAGED, appCopy]);
  appBefore = hashTree(path.join(appCopy, 'Contents', 'Resources', 'app'));
  execFileSync('chmod', ['-R', 'a-w', appCopy]);
  executable = path.join(appCopy, 'Contents', 'MacOS', 'Renaski');
  args = [];
} else {
  // The Electron binary itself (the `electron` package exports its path), not the npm shim.
  executable = createRequire(import.meta.url)('electron');
  args = [DESKTOP];
}

/** The shell's environment: built here; nothing of this terminal's own rides along. No node, npm or npx is on PATH. */
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: home,
  TMPDIR: os.tmpdir(),
  RENASKI_DESKTOP_DATA_DIR: qaDataDir,
  RENASKI_DESKTOP_SECRET_STORE: 'file',
  RENASKI_DESKTOP_QA: '1',
};

let output = '';
async function launch() {
  const app = await electron.launch({ executablePath: executable, args, env, cwd: sandbox, timeout: 60_000 });
  app.process().stdout?.on('data', (c) => (output += c.toString()));
  app.process().stderr?.on('data', (c) => (output += c.toString()));
  const win = await app.firstWindow();
  await win.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: READY_MS });
  await win.waitForLoadState('domcontentloaded');
  // Which start page this launch showed (desktop/src/main.ts).
  const start = await app.evaluate(() => globalThis.__renaskiStartPage ?? null);
  return { app, win, start };
}

function request(url, headers = {}) {
  return new Promise((resolve) => {
    const req = http.request(url, { headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
}

const cookieOf = (app) =>
  app.evaluate(async ({ session }) => {
    const all = await session.fromPartition('renaski-desktop').cookies.get({});
    return all.map((c) => ({ name: c.name, value: c.value, domain: c.domain, hostOnly: c.hostOnly, path: c.path, httpOnly: c.httpOnly, sameSite: c.sameSite, secure: c.secure, session: c.session }));
  });
const launcherPid = (app) => app.evaluate(() => globalThis.__renaskiLauncherPid);
const externals = (app) => app.evaluate(() => [...(globalThis.__renaskiExternal ?? [])]);

function processes() {
  return execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }));
}
const alive = (pid) => processes().some((p) => p.pid === pid);
const postgresOfDrill = () => processes().filter((p) => p.command.includes(dataDir) && /postgres/.test(p.command));
async function waitFor(predicate, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** The pids of a process and everything it started. */
function treeOf(rootPid) {
  const all = processes();
  const found = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (found.has(p.ppid) && !found.has(p.pid)) found.add(p.pid), (grew = true);
  }
  return [...found];
}

/** What the sockets of those processes are: every internet socket, as lsof names it. */
function sockets(pids) {
  let out = '';
  try {
    out = execFileSync('lsof', ['-nP', '-a', '-p', pids.join(','), '-i'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (err) {
    out = err.stdout ?? ''; // lsof exits 1 when it lists nothing
  }
  return out.split('\n').slice(1).filter(Boolean).map((line) => line.split(/\s+/).slice(8).join(' '));
}
const loopback = /^(127\.0\.0\.1|\[::1\]|localhost)$/;
/** A socket name is on this machine only when every address in it is loopback: `127.0.0.1:5434->127.0.0.1:60000 (ESTABLISHED)`, `127.0.0.1:4747 (LISTEN)`. */
function onLoopbackOnly(name) {
  const hosts = name.replace(/\s*\(.*\)$/, '').split('->').map((half) => half.replace(/:\d+$/, ''));
  return hosts.every((h) => loopback.test(h));
}

async function main() {
  if (PACKAGED) {
    const whichNode = execFileSync('/bin/sh', ['-c', 'command -v node npm npx || true'], { env: { PATH: env.PATH }, encoding: 'utf8' }).trim();
    check('no node, npm or npx on the PATH the app is started with', whichNode === '');
  }

  // --- start, authenticate ---------------------------------------------------
  const first = await launch();
  const url = first.win.url();
  const origin = new URL(url).origin;
  check('the window loaded the dashboard on 127.0.0.1', /^http:\/\/127\.0\.0\.1:\d+\/$/.test(origin + '/'));
  check('a first launch plays the startup motion (start-page.ts)', first.start === 'motion');
  check('a first launch opens Welcome', new URL(url).pathname === '/welcome');
  check('the page answered (not a refusal)', (await first.win.evaluate(() => document.body?.innerText?.length ?? 0)) > 0);
  if (PACKAGED) {
    const facts = await first.app.evaluate(({ app }) => ({ arch: process.arch, packaged: app.isPackaged, node: process.versions.node, electron: process.versions.electron, version: app.getVersion() }));
    check(`the app is packaged and runs as ${EXPECT_ARCH}`, facts.packaged === true && facts.arch === EXPECT_ARCH);
    process.stdout.write(`      electron ${facts.electron}, node ${facts.node}, app ${facts.version}, ${facts.arch}\n`);
    const icon = fs.readFileSync(path.join(appCopy, 'Contents', 'Resources', 'icon.icns'));
    check('the packaged icon is the approved one (desktop/icon/icon.json), not the stock icon', createHash('sha256').update(icon).digest('hex') === ICON_RECORD.icnsSha256);
  } else {
    // ADR 1064, icon addendum: the development shell shows the same approved icon in the Dock.
    const preview = path.join(REPO, ICON_RECORD.preview);
    const dock = await first.app.evaluate(() => globalThis.__renaskiDockIcon ?? null);
    check('the development shell set the Dock icon to the approved preview', dock !== null && dock.file === path.basename(preview) && dock.sha256 === ICON_RECORD.previewSha256 && createHash('sha256').update(fs.readFileSync(preview)).digest('hex') === ICON_RECORD.previewSha256);
  }
  const cookies = await cookieOf(first.app);
  const session = cookies.find((c) => c.name === 'renaski_desktop_session');
  check('one session cookie, for 127.0.0.1 only', cookies.length === 1 && session?.domain === '127.0.0.1' && session.hostOnly === true);
  check('the cookie is HttpOnly, SameSite=Strict, Path=/, a session cookie', session?.httpOnly === true && session.sameSite === 'strict' && session.path === '/' && session.session === true);
  check('the page’s JavaScript cannot read it', (await first.win.evaluate(() => document.cookie)) === '');
  check('the page has no Node: no require, no process', (await first.win.evaluate(() => typeof window.require === 'undefined' && typeof window.process === 'undefined')) === true);
  const token = session?.value ?? '';
  check('the cookie is what the dashboard asks for', (await request(url, { cookie: `renaski_desktop_session=${token}` })) === 200);
  check('without it the dashboard refuses (401)', (await request(url)) === 401);
  check('the token is not in the URL', !first.win.url().includes(token));
  if (PACKAGED) {
    const dbPage = await request(`${origin}/runs`, { cookie: `renaski_desktop_session=${token}` });
    check('a page that reads the database answers (Postgres up, migrations applied, the Prisma client on the pg adapter)', dbPage === 200);
    check('the data folder holds a database made by this run', fs.existsSync(path.join(dataDir, 'postgres', 'PG_VERSION')) && fs.existsSync(path.join(dataDir, 'db.json')));
    check('db.json is owner-only', (fs.statSync(path.join(dataDir, 'db.json')).mode & 0o077) === 0);
    const log = fs.readFileSync(path.join(dataDir, 'logs', 'desktop.log'), 'utf8');
    // The migrations the app carries, against what its own Prisma client (on the pg adapter, ADR 1071) reads from the database it just made, run with the app's own Node.
    const carried = fs.readdirSync(path.join(appCopy, 'Contents', 'Resources', 'app', 'prisma', 'migrations'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
    const url = `postgresql://${encodeURIComponent(state.user)}:${encodeURIComponent(state.password)}@127.0.0.1:${state.port}/postgres`;
    const probe = `const { newPrismaClient } = require('./dist/db-client.js'); const p = newPrismaClient(process.env.DATABASE_URL); p.$queryRaw\`SELECT count(*)::int AS n, count(finished_at)::int AS done FROM _prisma_migrations\`.then((r) => { console.log(JSON.stringify(r[0])); return p.$disconnect(); }).catch((e) => { console.error(String(e.message).split('\\n')[0]); process.exit(1); });`;
    let applied = null;
    try {
      applied = JSON.parse(execFileSync(executable, ['-e', probe], { env: { ELECTRON_RUN_AS_NODE: '1', PATH: env.PATH, HOME: home, DATABASE_URL: url }, cwd: path.join(appCopy, 'Contents', 'Resources', 'app'), encoding: 'utf8' }));
    } catch (err) {
      process.stdout.write(`      probe failed: ${String(err.stderr ?? err.message).split('\n')[0]}\n`);
    }
    check(`every migration the app carries is applied (${carried} carried, ${applied?.done ?? '?'} finished)`, applied !== null && applied.n === carried && applied.done === carried);
    check('the log shows no AI call and no source read', !/ai: (calling|every eligible)|fetch-job: using active searches/.test(log));
    check('temporary files and the engine cache are the profile’s own', fs.existsSync(path.join(dataDir, 'tmp')) && fs.existsSync(path.join(dataDir, 'cache')));
  }

  // --- what the app's processes hold open -------------------------------------
  const shellPid = first.app.process().pid;
  if (PACKAGED) {
    const names = [];
    for (let i = 0; i < 4; i++) {
      names.push(...sockets(treeOf(shellPid)));
      await new Promise((r) => setTimeout(r, 1_000));
    }
    const remote = [...new Set(names.filter((n) => !onLoopbackOnly(n)))];
    check(`every socket the app and what it started hold is on loopback (${new Set(names).size} distinct seen)`, remote.length === 0);
    if (remote.length) process.stdout.write(`      not loopback: ${remote.join(' | ')}\n`);
    check('nothing listens on a wildcard or another interface', names.every((n) => !/^(\*|0\.0\.0\.0|\[::\]):\d+/.test(n)));
  }

  // --- which FFmpeg the app loaded (the LGPL replacement drill, F7 Phase A) ---------------------------------------
  // Given the digest of a replacement put into the app, the library every process of the app maps must be that file,
  // inside the copy that ran: lsof names the file each process has mapped, and its bytes are hashed here.
  const expectFfmpeg = process.env.RENASKI_DRILL_EXPECT_FFMPEG_SHA256;
  if (PACKAGED && expectFfmpeg) {
    let mapped = [];
    try {
      const out = execFileSync('lsof', ['-nP', '-a', '-p', treeOf(shellPid).join(','), '-Fn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      mapped = [...new Set(out.split('\n').filter((l) => l.startsWith('n') && l.endsWith('/libffmpeg.dylib')).map((l) => l.slice(1)))];
    } catch {
      mapped = [];
    }
    const digest = (f) => {
      try {
        return createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      } catch {
        return null;
      }
    };
    const realCopy = fs.realpathSync(appCopy);
    check(`the app has libffmpeg.dylib mapped (${mapped.length} path(s))`, mapped.length > 0);
    check('every libffmpeg.dylib mapped is inside the app copy that ran', mapped.length > 0 && mapped.every((m) => m.startsWith(`${realCopy}/`) || m.startsWith(`${appCopy}/`)));
    check(`the mapped libffmpeg.dylib is the replacement (${expectFfmpeg.slice(0, 12)}…)`, mapped.length > 0 && mapped.every((m) => digest(m) === expectFfmpeg));
  }

  // --- what the page may reach ----------------------------------------------
  // A release opens outside links in the person's browser: the drill catches the call in the app's main process, where
  // the release code makes it, so nothing opens on the machine running the drill and the links are still checked.
  if (RELEASE) await first.app.evaluate(({ shell }) => {
    const caught = globalThis.__renaskiExternal;
    shell.openExternal = async (link) => void caught.push(link);
  });
  await first.win.evaluate(() => {
    window.open('https://example.com/opened-by-window-open', '_blank');
    window.open('file:///etc/hosts');
    window.open(location.origin + '/runs');
  });
  await first.win.waitForTimeout(500);
  check('no second window opens', first.app.windows().length === 1);
  await first.win.evaluate(() => {
    location.href = 'https://example.com/navigated';
  });
  await first.win.waitForTimeout(1_000);
  check('navigating away stays on the dashboard', new URL(first.win.url()).origin === origin);
  const recorded = await externals(first.app);
  check(`https links go to the person’s browser (${RELEASE ? 'caught by the drill before the browser' : 'recorded in QA'})`, recorded.includes('https://example.com/opened-by-window-open') && recorded.includes('https://example.com/navigated'));
  check('a file: link goes nowhere', !recorded.some((l) => l.startsWith('file:')));
  const reach = await first.win.evaluate(async () => {
    const tryFetch = async (target) => fetch(target, { mode: 'no-cors' }).then(() => 'reached', () => 'blocked');
    return { other: await tryFetch('https://example.com/'), otherPort: await tryFetch('http://127.0.0.1:1/') };
  });
  check('the page cannot fetch another site', reach.other === 'blocked');
  check('the page cannot fetch another local port', reach.otherPort === 'blocked');

  // --- a second launch --------------------------------------------------------
  const second = spawn(executable, args, { env, cwd: sandbox, stdio: 'ignore' });
  const secondExit = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('still running'), 20_000);
    second.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  if (secondExit === 'still running') second.kill('SIGKILL');
  check('a second launch quits and leaves the first running', secondExit === 0 && first.app.windows().length === 1);

  // --- the dashboard restarts on another port ---------------------------------
  const launcher = await launcherPid(first.app);
  const dashboard = processes().find((p) => p.ppid === launcher && /web[\\/]server\.js/.test(p.command));
  check('the dashboard runs under the launcher', Boolean(dashboard));
  if (dashboard) process.kill(dashboard.pid, 'SIGKILL');
  const moved = await waitFor(() => first.win.url().startsWith('http://127.0.0.1:') && new URL(first.win.url()).origin !== origin, 60_000);
  check('after a dashboard crash the window follows it to its new port', moved);
  const newUrl = first.win.url();
  await first.win.waitForLoadState('domcontentloaded');
  const after = await cookieOf(first.app);
  check('only the new origin’s cookie is left', after.length === 1 && after[0].domain === '127.0.0.1');
  check('the new dashboard lets the window in', (await request(newUrl, { cookie: `renaski_desktop_session=${after[0]?.value}` })) === 200);
  check('the token stays the same within one launch', after[0]?.value === token);

  // --- a normal quit -----------------------------------------------------------
  await first.app.close();
  check('quitting stops the launcher', await waitFor(() => !alive(launcher), 120_000));
  check('quitting stops Postgres (no process on this data folder)', await waitFor(() => postgresOfDrill().length === 0, 60_000));
  check('no lock or postmaster.pid is left', !fs.existsSync(path.join(dataDir, 'applypack.pid')) && !fs.existsSync(path.join(dataDir, 'postgres', 'postmaster.pid')));
  check('the shell process is gone', !alive(shellPid));

  // --- a killed shell, then a new launch ------------------------------------
  const killed = await launch();
  check('a later launch does not play it again', killed.start === 'still');
  const killedLauncher = await launcherPid(killed.app);
  const killedToken = (await cookieOf(killed.app))[0]?.value;
  check('a new launch makes a new token', killedToken && killedToken !== token);
  process.kill(killed.app.process().pid, 'SIGKILL');
  check('a killed shell takes the launcher down with it', await waitFor(() => !alive(killedLauncher), 120_000));
  check('… and Postgres', await waitFor(() => postgresOfDrill().length === 0, 60_000));
  const recovered = await launch();
  check('the next launch starts cleanly after a kill', /^http:\/\/127\.0\.0\.1:\d+\//.test(recovered.win.url()));
  const recoveredLauncher = await launcherPid(recovered.app);
  await recovered.app.close();
  await waitFor(() => !alive(recoveredLauncher), 120_000);

  // --- where the token must never be, and what must not have been touched --------
  const logFile = fs.readFileSync(path.join(dataDir, 'logs', 'desktop.log'), 'utf8');
  check('no token in the shell’s or the launcher’s output, or in the log file', ![token, killedToken].some((t) => output.includes(t) || logFile.includes(t)));
  check('no token on any command line', !processes().some((p) => p.command.includes(token)));
  check('the shell kept its files inside the profile’s folder', fs.existsSync(path.join(dataDir, 'shell')));
  check('the legacy folder is exactly as it was', fs.readdirSync(legacyDir).join(',') === legacyBefore && fs.readFileSync(path.join(legacyDir, 'synthetic-marker'), 'utf8') === 'not real data');
  const homeNow = fs.readdirSync(home).sort().join(',');
  const stray = ['.cache', '.codex', '.claude', '.gemini', path.join('Library', 'Logs'), path.join('Library', 'Caches'), path.join('Library', 'Preferences'), path.join('Library', 'Saved Application State')].filter((p) => fs.existsSync(path.join(home, p)));
  check('nothing new in the home folder: no ~/.cache, no logs, caches or preferences, no other app folder', homeNow === homeBefore && stray.length === 0);
  if (homeNow !== homeBefore || stray.length) process.stdout.write(`      home had ${homeBefore}, has ${homeNow}; stray: ${stray.join(', ')}\n`);
  const support = path.join(home, 'Library', 'Application Support');
  check(RELEASE ? 'Application Support holds the legacy stand-in and the release profile, nothing else' : 'Application Support holds only the legacy stand-in', fs.readdirSync(support).sort().join(',') === (RELEASE ? `Renaski,${PROFILE_NAME}` : 'Renaski'));
  if (RELEASE) {
    check('a release ignores the QA data-folder override: nothing was made there', !fs.existsSync(qaDataDir));
    check('the release profile is inside the drill’s made-up home', dataDir.startsWith(`${home}${path.sep}`) && fs.existsSync(path.join(dataDir, 'db.json')));
    // The app's Keychain is the login keychain of its HOME: under the made-up home there is none, so no real item is reachable.
    const keychains = spawnSync('/usr/bin/security', ['list-keychains', '-d', 'user'], { env: { PATH: env.PATH, HOME: home }, encoding: 'utf8' });
    check('under the drill’s home the release app reaches no real keychain', keychains.stdout.trim() === '');
  }
  if (PACKAGED) {
    const appAfter = hashTree(path.join(appCopy, 'Contents', 'Resources', 'app'));
    const different = [...new Set([...appBefore.keys(), ...appAfter.keys()])].filter((p) => appBefore.get(p) !== appAfter.get(p));
    check(`the app, run read-only, is exactly as it was (${appAfter.size} entries)`, different.length === 0);
    execFileSync('codesign', ['--verify', '--deep', '--strict', appCopy], { stdio: 'ignore' });
    check('its ad-hoc signature still verifies after the runs', true);
  }
}

main()
  .catch((err) => check(`drill ran to the end (${String(err?.message ?? err).split('\n')[0]})`, false))
  .finally(() => {
    for (const p of postgresOfDrill()) process.kill(p.pid, 'SIGTERM');
    if (appCopy) execFileSync('chmod', ['-R', 'u+w', path.dirname(appCopy)]);
    fs.rmSync(sandbox, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    process.stdout.write(`\n${results.length - failed}/${results.length} checks held.\n`);
    process.exit(failed === 0 ? 0 : 1);
  });
