import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { profileKey, type KeyProtector } from '../../src/desktop-shell/key-file';
import { StopWatch, type StopFiles } from '../../src/desktop-shell/stop-watch';

/*
 * What only the Windows shell does, kept apart from main.ts: its identity on
 * the taskbar, the key its secrets are sealed with, and a stop that can come
 * from outside the window (the installer, or Windows signing the person out).
 */

/** The application identity the installer's shortcut carries (desktop/identity.json), so the window and the shortcut are one app. */
const APP_USER_MODEL_ID = 'io.github.kereneyal.renaski';
const STOP_POLL_MS = 1_000;

const protector: KeyProtector = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  protect: (text) => safeStorage.encryptStringAsync(text),
  unprotect: async (wrapped) => {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(wrapped);
    return { text: result, rewrap: shouldReEncrypt };
  },
};

/** The profile's key, unwrapped by Windows; only after the app is ready. Throws, with words for the person, when it cannot be had. */
export const windowsKey = (dataDir: string): Promise<Buffer> => profileKey(dataDir, protector);

export function setWindowsIdentity(development: boolean): void {
  app.setAppUserModelId(development ? `${APP_USER_MODEL_ID}.dev` : APP_USER_MODEL_ID);
}

const stopFiles: StopFiles = {
  mtimeMs: (file) => {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
  },
  remove: (file) => fs.rmSync(file, { force: true }),
};

/**
 * Two ways a stop arrives that no window event brings. Windows ending the
 * session: the launcher is asked through its stop file at once, for Windows
 * waits seconds, not minutes (what Postgres has not finished it recovers at the
 * next start). And the installer's stop file when no launcher is left to read it.
 * A stop file an earlier run left behind is removed first and never obeyed
 * (src/desktop-shell/stop-watch.ts). The watch tells main.ts whether a stop was asked for.
 */
export function watchWindowsStops(dataDir: string, launcherRuns: () => boolean): StopWatch {
  const request = path.join(dataDir, 'stop-requested');
  const watch = new StopWatch(request, stopFiles, Date.now());
  app.on('browser-window-created', (_event, win) => {
    win.on('session-end', () => {
      watch.markRequested();
      try {
        fs.writeFileSync(request, '');
      } catch {
        // The launcher also stops when this process is gone.
      }
    });
  });
  setInterval(() => {
    if (watch.poll(launcherRuns())) app.quit();
  }, STOP_POLL_MS).unref();
  return watch;
}
