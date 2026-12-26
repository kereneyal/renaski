import { setWindowsIdentity, watchWindowsStops, windowsKey } from './windows';
import { answerKeyRequests } from '../../src/secrets/master-key';
import { ALREADY_RUNNING_MESSAGE, windowsExitAction, type StopWatch } from '../../src/desktop-shell/stop-watch';
import { isLauncherMessage } from '../../src/local/supervise';
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, Menu, session, shell, systemPreferences, type Session } from 'electron';
import {
  allowedRequest,
  DATA_SUBDIRS,
  devDockIcon,
  externalLink,
  isDashboardUrl,
  launcherEnv,
  readDesktopReady,
  sessionCookie,
  shellAppDataDir,
  shellChannel,
  shellDataDir,
  shellProfile,
  shellSecretStore,
  type DashboardReady,
} from '../../src/desktop-shell/policy';
import { holdMs, START_SURFACE, START_SYMBOL, START_WORDMARK, startMode, startPageHtml, type StartMode } from '../../src/desktop-shell/start-page';

/*
 * The desktop shell (ADR 1064, P1-3, P1-4): one window on the dashboard the
 * existing launcher brings up, nothing more. Every decision is in
 * `src/desktop-shell/policy.ts`; this file wires it to Electron. Run from the
 * repository it is the development profile; packaged, the production one (a
 * local QA build may ask for the development one).
 *
 * - One instance: a second launch focuses this window and quits.
 * - The launcher runs on this binary as Node (ELECTRON_RUN_AS_NODE), with an
 *   environment built key by key, in the development profile's folder.
 * - Its `desktop-ready` message (IPC only) gives the address and the token;
 *   the token becomes an HttpOnly, SameSite=Strict cookie for that origin in
 *   an in-memory session, and never reaches the page's JavaScript, a URL, a
 *   log or a command line.
 * - The window reaches the dashboard's origin and nothing else; links leave
 *   for the person's browser only as http(s) or mailto.
 * - Quitting asks the launcher to stop (its stop file) and waits for it.
 * - While the launcher works the window shows the start page
 *   (`src/desktop-shell/start-page.ts`): the Quantum Sphinx motion on a
 *   first launch, the still identity after that. The launcher never waits
 *   for it.
 */

// desktop/dist/desktop/src/main.js → the repository root, or the same folders inside a packaged app's
// Resources/app: the package keeps the repository's layout, so the launcher is found the same way in both.
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const LAUNCHER = path.join(ROOT, 'dist', 'local', 'launcher.js');
const READY_TIMEOUT_MS = 240_000;
const STOP_TIMEOUT_MS = 120_000;
/** An in-memory partition (no `persist:` prefix): the cookie, the cache and the storage leave with the shell. */
const PARTITION = 'renaski-desktop';

function readAppPackage(): unknown {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}
const CHANNEL = shellChannel(readAppPackage(), app.isPackaged);
const PROFILE = shellProfile(app.isPackaged, CHANNEL, process.env.RENASKI_DESKTOP_PROFILE);

let window: BrowserWindow | null = null;
let launcher: ChildProcess | null = null;
let current: DashboardReady | null = null;
let quitting = false;
/** Windows only: whether a stop was asked for in this run, and whether the launcher found another one running. */
let windowsStops: StopWatch | null = null;
let alreadyRunning = false;
let dataDir = '';
/** The start page in the window: what it plays, and when it was first on screen (null: not yet). */
let startPage: { mode: StartMode; shownAt: number | null } = { mode: 'still', shownAt: null };

/** QA runs (RENASKI_DESKTOP_QA=1, in a QA build only) record outside links instead of opening the person's browser. */
const QA = CHANNEL === 'local-qa' && process.env.RENASKI_DESKTOP_QA === '1';
const opened: string[] = [];
(globalThis as { __renaskiExternal?: string[] }).__renaskiExternal = opened;
function openOutside(link: string): void {
  if (QA) opened.push(link);
  else void shell.openExternal(link);
}

function log(line: string): void {
  process.stdout.write(`[renaski-desktop] ${line}\n`);
}

function page(title: string, body: string): string {
  const html = `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;margin:3rem;color:#333"><h1 style="font-size:20px">${title}</h1><p>${body}</p>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * The data folder, made by this process before the launcher sees it, owner
 * only (0700) and checked to be a real folder this user owns. This narrows
 * the gap between the launcher's path check and its use (P1-1 TOCTOU); it
 * cannot close it against another process running as this same user, which
 * could replace the folder between any two steps.
 */
function prepareDataDir(dir: string): void {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the data folder is not a real folder');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('the data folder belongs to another user');
  // Temporary files, the engine cache, logs and Electron's own files live inside it, owner only.
  for (const name of DATA_SUBDIRS) {
    const sub = path.join(dir, name);
    fs.mkdirSync(sub, { recursive: true, mode: 0o700 });
    const inner = fs.lstatSync(sub);
    if (inner.isSymbolicLink() || !inner.isDirectory()) throw new Error(`${name}/ in the data folder is not a real folder`);
  }
}

/** The launcher's output, kept in the profile's logs folder (a packaged app has no terminal). It never holds the token: the launcher never prints it. */
/** The licence file the package carries beside its resources (THIRD_PARTY_NOTICES.txt, written by the build). */
const LICENCES_FILE = 'licenses/THIRD_PARTY_NOTICES.txt';

/**
 * The About credits name the LGPL libraries, and the Help menu opens the notices file, so the sources and the
 * replacement steps are one click away (LGPL-2.1 §6, licences in the package). Only the standard menus and this item.
 */
function installMenuAndCredits(): void {
  const windows = process.platform === 'win32';
  app.setAboutPanelOptions({
    credits: windows
      ? 'FFmpeg (ffmpeg.dll), GNU libiconv and GNU gettext (libintl) are licensed under LGPL-2.1-or-later. Their corresponding source and the licence texts: Help > Third-party licences.'
      : 'FFmpeg (libffmpeg) and GNU libiconv are licensed under LGPL-2.1-or-later. Their corresponding source and the licence texts: Help > Third-party licences.',
  });
  const licences = path.join(process.resourcesPath, LICENCES_FILE);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      // The application menu is macOS's; on Windows Quit is under File, and About under Help.
      { role: windows ? 'fileMenu' : 'appMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [
          ...(windows ? [{ role: 'about' as const }] : []),
          {
            label: 'Third-party licences',
            click: () => {
              if (!fs.existsSync(licences)) {
                log('the licence file is not in the package');
                return;
              }
              void shell.openPath(licences).then((error) => {
                if (error) log(`the licence file did not open: ${error}`);
              });
            },
          },
        ],
      },
    ]),
  );
}

function openLog(): fs.WriteStream | null {
  try {
    const file = path.join(dataDir, 'logs', 'desktop.log');
    // One run's log is not allowed to grow without end: past 5 MB it starts again.
    if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) fs.rmSync(file);
    return fs.createWriteStream(file, { flags: 'a', mode: 0o600 });
  } catch {
    return null;
  }
}

function harden(ses: Session): void {
  // No camera, microphone, notifications or anything else a page may ask for.
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Every request the window makes goes to the dashboard's own origin, or nowhere.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const ok = allowedRequest(details.url, current?.origin ?? null);
    if (!ok) log(`blocked a request outside the dashboard (${new URL(details.url).protocol})`);
    callback({ cancel: !ok });
  });
}

/** Written once the first-launch motion has been on screen, so it does not play again. */
const motionMarker = (): string => path.join(dataDir, 'shell', 'startup-motion-shown');

/** The start page for this launch. A missing brand file or an unreadable setting costs the picture, never the start. */
function startPageUrl(): string {
  try {
    const hasDatabase = fs.existsSync(path.join(dataDir, 'postgres', 'PG_VERSION'));
    const mode = startMode({
      hasDatabase,
      alreadyShown: fs.existsSync(motionMarker()),
      reducedMotion: systemPreferences.getAnimationSettings().prefersReducedMotion,
    });
    const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
    const html = startPageHtml({ mode, firstLaunch: !hasDatabase, symbolSvg: read(START_SYMBOL), wordmarkSvg: read(START_WORDMARK) });
    startPage = { mode, shownAt: null };
    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  } catch (err) {
    log(`plain start page: ${err instanceof Error ? err.message : 'unknown error'}`);
    return page('Starting Renaski…', 'Starting the database and the dashboard. The first start takes longer.');
  }
}

/** The start page is on screen: its clock starts, and a motion is marked as shown. */
function startPageShown(): void {
  startPage.shownAt = performance.now();
  log(`start page: ${startPage.mode}`);
  // What the drill reads back.
  (globalThis as { __renaskiStartPage?: StartMode }).__renaskiStartPage = startPage.mode;
  if (startPage.mode !== 'motion') return;
  try {
    fs.writeFileSync(motionMarker(), '', { mode: 0o600 });
  } catch {
    // It would play once more; nothing else depends on the file.
  }
}

/** Lets a first-launch identity settle (2.8 s from its first frame at most, start-page.ts:holdMs), then fades the page while the dashboard loads. */
async function leaveStartPage(): Promise<void> {
  const contents = window?.webContents;
  if (!contents) return;
  const wait = holdMs(startPage.mode, startPage.shownAt === null ? null : performance.now() - startPage.shownAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  if (contents.isDestroyed()) return;
  if (startPage.mode === 'motion') {
    // The symbol has just had its entrance: the dashboard's own mark does not make a second one on this page.
    contents.once('did-navigate', () => void contents.insertCSS('.qs-awakening { animation: none !important; }').catch(() => undefined));
  }
  void contents.executeJavaScript("document.body.classList.add('leaving')").catch(() => undefined);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: PROFILE === 'production' ? 'Renaski' : 'Renaski Desktop (development)',
    show: true,
    backgroundColor: START_SURFACE,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      // The developer tools are for QA builds; a release has none.
      devTools: CHANNEL === 'local-qa',
    },
  });
  const contents = win.webContents;
  contents.on('will-navigate', (event, target) => {
    if (current && isDashboardUrl(target, current.origin)) return;
    event.preventDefault();
    const link = externalLink(target);
    if (link) openOutside(link);
  });
  contents.on('will-redirect', (event, target) => {
    if (current && isDashboardUrl(target, current.origin)) return;
    event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    // No second window, ever: a link meant for a new tab opens in the person's browser when it is one.
    const link = externalLink(url);
    if (link && !(current && isDashboardUrl(url, current.origin))) openOutside(link);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  win.on('closed', () => {
    window = null;
  });
  contents.once('dom-ready', startPageShown);
  void win.loadURL(startPageUrl());
  return win;
}

async function showDashboard(ready: DashboardReady): Promise<void> {
  const ses = session.fromPartition(PARTITION);
  const previous = current;
  current = ready;
  // A restarted dashboard is a new port: the old origin's cookie goes, the new one is set before anything loads.
  if (previous && previous.origin !== ready.origin) await ses.cookies.remove(previous.url, sessionCookie(previous).name);
  await ses.cookies.set(sessionCookie(ready));
  log(`dashboard ready on ${ready.origin}`);
  if (!previous) {
    await leaveStartPage();
    // Renaski stopped, or its dashboard moved, while the page was leaving: that event shows its own page.
    if (current !== ready) return;
  }
  await window?.loadURL(ready.url);
}

/** `key`: on Windows, what the profile's secrets are sealed with; it goes to the launcher over IPC and nowhere else. */
function startLauncher(key?: Buffer): void {
  const parent = process.env;
  const env = launcherEnv({
    platform: process.platform,
    parent,
    profile: PROFILE,
    dataDir,
    secretStore: shellSecretStore(process.platform, CHANNEL, parent.RENASKI_DESKTOP_SECRET_STORE),
  });
  if (!fs.existsSync(LAUNCHER)) throw new Error('the launcher is missing from this build');
  const logFile = openLog();
  // The launcher's only argument is `start`; the token comes back over this IPC channel.
  const child = fork(LAUNCHER, ['start'], { cwd: ROOT, env, execPath: process.execPath, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  launcher = child;
  // The launcher asks for the key; it is answered with it, or told at once that there is none.
  answerKeyRequests(child, key, 'launcher');
  (globalThis as { __renaskiLauncherPid?: number }).__renaskiLauncherPid = child.pid;
  child.stdout?.on('data', (chunk: Buffer) => {
    logFile?.write(chunk);
    process.stdout.write(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    logFile?.write(chunk);
    process.stderr.write(chunk);
  });
  const timer = setTimeout(() => {
    if (!current) fail('The dashboard did not start in time. The terminal shows what the launcher said.');
  }, READY_TIMEOUT_MS);
  child.on('message', (message) => {
    if (process.platform === 'win32') {
      if (isLauncherMessage(message, 'stop-requested')) windowsStops?.markRequested();
      if (isLauncherMessage(message, 'already-running')) alreadyRunning = true;
    }
    const ready = readDesktopReady(message);
    if (!ready) return;
    clearTimeout(timer);
    void showDashboard(ready).catch((err: unknown) => fail(`The window could not open the dashboard (${err instanceof Error ? err.message : 'unknown'}).`));
  });
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    logFile?.end();
    launcher = null;
    current = null;
    if (quitting) return;
    // Windows: the app leaves with its launcher only when a stop was asked for (the installer, or signing out).
    if (process.platform === 'win32') {
      const action = windowsExitAction(code, { stopRequested: windowsStops?.wasRequested ?? false, alreadyRunning });
      if (action === 'quit') {
        app.quit();
        return;
      }
      if (action === 'already-running') {
        fail(ALREADY_RUNNING_MESSAGE);
        return;
      }
    }
    fail(`Renaski stopped (${code === null ? `signal ${signal}` : `exit code ${code}`}). The terminal shows what it said. Close this window and start it again.`);
  });
}

function fail(message: string): void {
  log(message);
  void window?.loadURL(page('Renaski could not run', message));
}

/** Asks the launcher to stop through the file it watches, and waits for it — and with it the worker, the dashboard and Postgres. */
function stopLauncher(): Promise<void> {
  const child = launcher;
  if (!child || child.exitCode !== null) return Promise.resolve();
  fs.writeFileSync(path.join(dataDir, 'stop-requested'), '');
  return new Promise((resolve) => {
    const force = setTimeout(() => {
      log('the launcher did not stop in time; ending it');
      child.kill('SIGTERM');
      resolve();
    }, STOP_TIMEOUT_MS);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
  });
}

// Before anything else, and before the single-instance lock (which lives in the user-data folder): the
// profile's data folder, made and checked here, and Electron's own files (its lock, its caches) kept inside
// it — never in a folder of the legacy install or of the developer's other apps.
try {
  // The application-data folder of the home this process was started with (policy.ts:shellAppDataDir).
  dataDir = shellDataDir(shellAppDataDir(process.platform, os.homedir(), app.getPath('appData'), process.env.LOCALAPPDATA), PROFILE, CHANNEL, process.env.RENASKI_DESKTOP_DATA_DIR);
  prepareDataDir(dataDir);
  app.setPath('userData', path.join(dataDir, 'shell'));
  app.setPath('sessionData', path.join(dataDir, 'shell'));
  // Nothing of Electron's lands in ~/Library/Logs, the system's temp folder or a crash folder outside the profile.
  app.setPath('logs', path.join(dataDir, 'logs'));
  app.setPath('temp', path.join(dataDir, 'tmp'));
  app.setPath('crashDumps', path.join(dataDir, 'shell', 'crashes'));
} catch (err) {
  log(`refused to start: ${err instanceof Error ? err.message : 'unknown error'}`);
  dataDir = '';
  process.exitCode = 1;
}

if (!dataDir || !app.requestSingleInstanceLock()) {
  // Refused above, or another shell already runs: it focuses its window (below), this one leaves.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void stopLauncher().finally(() => {
      log('stopped');
      app.exit(0);
    });
  });
  app.on('window-all-closed', () => app.quit());
  if (process.platform === 'win32') {
    setWindowsIdentity(PROFILE === 'development');
    windowsStops = watchWindowsStops(dataDir, () => launcher !== null);
  }
  void app.whenReady().then(() => {
    installMenuAndCredits();
    const dockIcon = devDockIcon(app.isPackaged, process.platform, ROOT);
    if (dockIcon && app.dock && fs.existsSync(dockIcon)) {
      app.dock.setIcon(dockIcon);
      const shown = { file: path.basename(dockIcon), sha256: createHash('sha256').update(fs.readFileSync(dockIcon)).digest('hex') };
      // What the drill reads back: the file the Dock was given, and its digest.
      (globalThis as { __renaskiDockIcon?: typeof shown }).__renaskiDockIcon = shown;
      log(`dock icon ${shown.file} sha256 ${shown.sha256}`);
    }
    harden(session.fromPartition(PARTITION));
    window = createWindow();
    if (process.platform === 'win32') {
      // The key Windows protects is unwrapped first; without it nothing starts (windows.ts).
      windowsKey(dataDir)
        .then((key) => {
          if (!quitting) startLauncher(key);
        })
        .catch((err: unknown) => fail(`Renaski could not start: ${err instanceof Error ? err.message.replace(/\.$/, '') : 'unknown error'}.`));
    } else {
      // macOS: as it always was, at once and in this turn.
      try {
        startLauncher();
      } catch (err) {
        fail(`Renaski could not start: ${err instanceof Error ? err.message : 'unknown error'}.`);
      }
    }
  });
}
