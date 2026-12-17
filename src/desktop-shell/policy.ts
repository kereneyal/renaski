import path from 'node:path';
import type { BuildChannel } from '../packaging/app-manifest';
import { DESKTOP_PRISMA_MIRROR } from '../local/prisma-overrides';
import { DESKTOP_COOKIE, DESKTOP_HOST, isDesktopToken } from '../web/desktop-access';

/*
 * The development desktop shell's rules (ADR 1064, P1-3), pure, so the root
 * test suite holds them: what the Electron main process passes to the
 * launcher, which addresses its window may reach, which links leave for the
 * person's own browser, and the cookie it sets. `desktop/src/main.ts` is the
 * Electron side and asks these; it makes no decision of its own.
 */

export type ShellSecretStore = 'keychain' | 'sealed' | 'file';
export type ShellProfile = 'development' | 'production';
/** Each profile's data folder name (`local/desktop-mode.ts` holds the same two). */
const PROFILE_DIRS: Readonly<Record<ShellProfile, string>> = { development: 'Renaski Desktop Dev', production: 'Renaski Desktop' };

/**
 * Which build this is. A shell run from the repository (`npm start` in
 * desktop/) is a QA run. A packaged app is one only when its package.json says
 * `renaskiDesktop.channel: "local-qa"`, which `desktop-build` writes for local
 * builds; anything else — a missing field, another value — is a release, and a
 * release ignores every QA-only variable below.
 */
export function shellChannel(appPackage: unknown, packaged: boolean): BuildChannel {
  if (!packaged) return 'local-qa';
  const channel = (appPackage as { renaskiDesktop?: { channel?: unknown } } | null)?.renaskiDesktop?.channel;
  return channel === 'local-qa' ? 'local-qa' : 'release';
}

/**
 * The profile: a run from the repository is the development one, a packaged
 * app the production one — except that a local QA build may be told, by
 * RENASKI_DESKTOP_PROFILE=development, to use the development folder and
 * Keychain service so a test never touches the production profile's.
 */
export function shellProfile(packaged: boolean, channel: BuildChannel, qaProfile: string | undefined): ShellProfile {
  if (!packaged) return 'development';
  return channel === 'local-qa' && qaProfile?.trim() === 'development' ? 'development' : 'production';
}

/** The system paths the launcher needs (`ps`, `pg_ctl`'s helpers); never the developer's own PATH. */
const SAFE_PATH: Readonly<Record<string, string>> = {
  darwin: '/usr/bin:/bin:/usr/sbin:/sbin',
  linux: '/usr/bin:/bin:/usr/sbin:/sbin',
};

/**
 * The Windows PATH the app's processes get, built from known folders and never from the person's own PATH: Windows'
 * own tools first (PowerShell answers which process holds a lock), then the places an AI command line tool the person
 * installed lives in — Node's, npm's per-user folder, and the native installers' `.local\\bin`.
 */
export function windowsPath(parent: NodeJS.ProcessEnv): string {
  const w = path.win32;
  const root = parent.SystemRoot || parent.SYSTEMROOT || 'C:\\Windows';
  const dirs = [w.join(root, 'System32'), root, w.join(root, 'System32', 'Wbem'), w.join(root, 'System32', 'WindowsPowerShell', 'v1.0')];
  if (parent.ProgramFiles) dirs.push(w.join(parent.ProgramFiles, 'nodejs'));
  if (parent.APPDATA) dirs.push(w.join(parent.APPDATA, 'npm'));
  if (parent.USERPROFILE) dirs.push(w.join(parent.USERPROFILE, '.local', 'bin'));
  return dirs.filter((d) => w.isAbsolute(d) && !d.includes(';')).join(';');
}

/** What Windows programs expect to find besides the profile folders; none of it is a credential. */
const WINDOWS_KEYS = ['COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramData', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME'] as const;

export interface ShellEnvInput {
  platform: NodeJS.Platform;
  /** The shell's own environment: only HOME, the Windows profile variables and LANG are copied from it. */
  parent: NodeJS.ProcessEnv;
  profile: ShellProfile;
  dataDir: string;
  secretStore: ShellSecretStore;
}

/** The sub-folders of the data folder the launcher's temporary files and caches live in (made by the shell, owner only). */
export const DATA_SUBDIRS = ['tmp', 'cache', 'logs', 'shell'] as const;

/**
 * The launcher's whole environment: built here, key by key. Nothing of the
 * developer's shell rides along — no API key, no DATABASE_URL, no
 * AI_PROVIDER, no NODE_OPTIONS — and the session token is not in it either:
 * it comes back over IPC. ELECTRON_RUN_AS_NODE makes this app's own binary
 * the Node that runs the launcher, the worker and the dashboard.
 */
export function launcherEnv(input: ShellEnvInput): Record<string, string> {
  const windows = input.platform === 'win32';
  const p = windows ? path.win32 : path;
  const tmp = p.join(input.dataDir, 'tmp');
  const env: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    APPLYPACK_DESKTOP: '1',
    APPLYPACK_DESKTOP_PROFILE: input.profile,
    APPLYPACK_DATA_DIR: input.dataDir,
    APPLYPACK_SECRET_STORE: input.secretStore,
    APPLYPACK_NO_OPEN: '1',
    PATH: windows ? windowsPath(input.parent) : (SAFE_PATH[input.platform] ?? input.parent.PATH ?? ''),
    // Temporary files and Prisma's engine cache live in the profile's folder, never in the home folder or a shared temp one.
    TMPDIR: tmp,
    // Windows reads these two, and fills them in with the person's shared folder when they are missing.
    ...(windows && { TEMP: tmp, TMP: tmp }),
    XDG_CACHE_HOME: p.join(input.dataDir, 'cache'),
    // The engines ship in the app. If a Prisma command ever tried to download one, it reaches nothing and fails loudly.
    [DESKTOP_PRISMA_MIRROR.name]: DESKTOP_PRISMA_MIRROR.value,
  };
  for (const key of ['HOME', 'LANG', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'SystemRoot', ...(windows ? WINDOWS_KEYS : [])]) {
    const value = input.parent[key];
    if (value) env[key] = value;
  }
  return env;
}

/**
 * The application-data folder the profile's folder goes under. On macOS it is `$HOME/Library/Application Support`,
 * taken from the home folder the process was started with (`os.homedir()`, which reads $HOME), not from Electron, which
 * asks macOS for the account's real folder whatever $HOME says. For a person opening the app the two are the same
 * folder; the difference is that the signed-app drill, which starts a release app with a made-up HOME, keeps it inside
 * that home — a release app honours no data-folder override, so a made-up HOME is the only isolation it can have
 * (DR-RC2). Without an absolute home, and on other systems, Electron's folder, as before. On Windows it is
 * LOCALAPPDATA, not the roaming folder Electron names: the database and the key Windows protects belong to one machine.
 */
export function shellAppDataDir(platform: NodeJS.Platform, home: string | undefined, electronAppData: string, localAppData?: string): string {
  if (platform === 'win32') {
    if (localAppData && path.win32.isAbsolute(localAppData)) return localAppData;
    if (home && path.win32.isAbsolute(home)) return path.win32.join(home, 'AppData', 'Local');
    throw new Error('Windows named no local application-data folder');
  }
  if (platform !== 'darwin' || !home || !path.isAbsolute(home)) return electronAppData;
  return path.join(home, 'Library', 'Application Support');
}

/**
 * Where the shell keeps its data: the profile's folder under the system's
 * application-data folder, or — in a QA build only — the folder
 * RENASKI_DESKTOP_DATA_DIR names, which must be absolute and carry the
 * profile's name. A release ignores the variable. The launcher checks the
 * folder again, through its real path.
 */
export function shellDataDir(appData: string, profile: ShellProfile, channel: BuildChannel, qaOverride: string | undefined): string {
  const name = PROFILE_DIRS[profile];
  const chosen = channel === 'local-qa' ? qaOverride?.trim() : undefined;
  if (!chosen) return path.join(appData, name);
  if (!path.isAbsolute(chosen) || path.basename(chosen) !== name) throw new Error(`RENASKI_DESKTOP_DATA_DIR must be an absolute folder named "${name}"`);
  return chosen;
}

/** The secret store for the launcher: on Windows always the sealed one, which no variable turns off; the Keychain on macOS, or — in a QA build only — the file store, when RENASKI_DESKTOP_SECRET_STORE says file. A release ignores the variable. */
export function shellSecretStore(platform: NodeJS.Platform, channel: BuildChannel, qaOverride: string | undefined): ShellSecretStore {
  if (platform === 'win32') return 'sealed';
  const chosen = channel === 'local-qa' ? qaOverride?.trim() : undefined;
  if (chosen === 'file') return 'file';
  if (chosen && chosen !== 'keychain') throw new Error('RENASKI_DESKTOP_SECRET_STORE must be keychain or file');
  return platform === 'darwin' ? 'keychain' : 'file';
}

export interface DashboardReady {
  origin: string;
  url: string;
  token: string;
}

/** The launcher's `desktop-ready` message, checked: an http URL on 127.0.0.1 with a real port, and a token of the right shape. Null otherwise. */
export function readDesktopReady(message: unknown): DashboardReady | null {
  if (typeof message !== 'object' || message === null) return null;
  const { type, url, token } = message as { type?: unknown; url?: unknown; token?: unknown };
  if (type !== 'desktop-ready' || typeof url !== 'string' || !isDesktopToken(token)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const port = Number(parsed.port);
  if (parsed.protocol !== 'http:' || parsed.hostname !== DESKTOP_HOST || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) return null;
  return { origin: parsed.origin, url: `${parsed.origin}/`, token };
}

/** Whether a URL the window is about to load is the dashboard itself: the exact origin, nothing else. */
export function isDashboardUrl(target: string, origin: string): boolean {
  try {
    return new URL(target).origin === origin;
  } catch {
    return false;
  }
}

/**
 * What a request the window makes may be: the dashboard's own origin, the
 * shell's own loading page (a data: URL it wrote) and the developer tools.
 * Everything else — another site, another port, a file — is cancelled.
 */
export function allowedRequest(target: string, origin: string | null): boolean {
  if (target.startsWith('data:text/html')) return true;
  if (target.startsWith('devtools://')) return true;
  return origin !== null && isDashboardUrl(target, origin);
}

/** A link leaves for the person's own browser only as https, http or mailto; anything else (file:, javascript:, a custom scheme) goes nowhere. */
export function externalLink(target: string): string | null {
  try {
    const parsed = new URL(target);
    return ['https:', 'http:', 'mailto:'].includes(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** The session cookie, as Electron's `session.cookies.set` takes it: this origin only, HttpOnly, SameSite=Strict, no expiry (gone with the shell). */
export function sessionCookie(ready: DashboardReady): {
  url: string;
  name: string;
  value: string;
  path: '/';
  httpOnly: true;
  secure: false;
  sameSite: 'strict';
} {
  return { url: ready.url, name: DESKTOP_COOKIE, value: ready.token, path: '/', httpOnly: true, secure: false, sameSite: 'strict' };
}

/**
 * The Dock icon the development shell shows (ADR 1064, icon addendum): the same
 * approved icon as the package, as its 1024 px preview, so a development run and
 * a packaged app look the same. A packaged app takes its icon from its own
 * `icon.icns` (Info.plist), so it is told nothing here; neither is a platform
 * without a Dock.
 */
export function devDockIcon(packaged: boolean, platform: NodeJS.Platform, root: string): string | null {
  if (packaged || platform !== 'darwin') return null;
  return path.join(root, 'desktop', 'icon', 'Renaski-1024.png');
}
