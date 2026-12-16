import fs from 'node:fs';
import path from 'node:path';
import { prismaOverrideProblems } from './prisma-overrides';

/*
 * Desktop mode (ADR 1064, P1-1): the packaged app runs the same launcher,
 * worker and dashboard as `npm start`, in a namespace of its own — its own
 * data folder, its own Keychain service — and with nothing read from a `.env`
 * or a developer's shell. Pure: the caller passes the environment, the
 * platform and the home folder.
 *
 * Every check here runs before any database or secret store is touched
 * (env-load.ts for every process, the launcher before it resolves anything),
 * and it fails closed: a configuration that could reach the legacy install's
 * data or credentials, or the other desktop namespace's, stops the process.
 */

export const DESKTOP_ENV = 'APPLYPACK_DESKTOP';
const DESKTOP_PROFILE_ENV = 'APPLYPACK_DESKTOP_PROFILE';
const KEYCHAIN_SERVICE_ENV = 'APPLYPACK_KEYCHAIN_SERVICE';
/** The variables `local/data-dir.ts` and `secrets/store.ts` read; named here so the checks read the same ones. */
const DATA_DIR_ENV = 'APPLYPACK_DATA_DIR';
const SECRET_STORE_ENV = 'APPLYPACK_SECRET_STORE';

/** What `npm start` has always used: its data folder's name on macOS and Windows, and its Keychain service. */
const LEGACY_NAMESPACE = 'Renaski';
/** The legacy data folder's name on Linux (`data-dir.ts`). */
const LEGACY_LINUX_DIR = 'applypack';

const DESKTOP_PROFILES = ['production', 'development'] as const;
export type DesktopProfile = (typeof DESKTOP_PROFILES)[number];

/** Each desktop profile's data folder name. */
const DESKTOP_DATA_DIRS: Readonly<Record<DesktopProfile, string>> = {
  production: 'Renaski Desktop',
  development: 'Renaski Desktop Dev',
};

/**
 * Each desktop profile's Keychain service. No spaces: `secrets/store.ts`
 * writes through `security -i`, whose stdin line names the service unquoted.
 */
const DESKTOP_KEYCHAIN_SERVICES: Readonly<Record<DesktopProfile, string>> = {
  production: 'Renaski-Desktop',
  development: 'Renaski-Desktop-Dev',
};

/**
 * Variables a developer's shell or `.env` may hold that a desktop process must
 * never inherit: credentials, an outside database, and an AI engine chosen
 * for the person. The app supplies its configuration explicitly; any of these
 * set means it came from somewhere else.
 */
export const DESKTOP_FORBIDDEN_ENV = [
  'DATABASE_URL',
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_CHAT_ID',
  'DISCORD_WEBHOOK_URL',
  'APPLYPACK_BACKUP_KEY',
  'WEB_BASIC_AUTH',
  'PRIVACY_GUARD_TERMS',
  'PRIVACY_GUARD_TERMS_FILE',
] as const;

const KEYCHAIN_SERVICE_SHAPE = /^[A-Za-z0-9._-]{1,64}$/;

/** A failure of the desktop configuration: every problem, by name, never a value. */
export class DesktopConfigError extends Error {
  override name = 'DesktopConfigError';
  constructor(readonly problems: readonly string[]) {
    super(`Renaski refused to start: the configuration is not safe.\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

/** Whether this process runs in desktop mode. Only `1` and an absent or empty value are answers; anything else is refused. */
export function desktopMode(env: NodeJS.ProcessEnv): boolean {
  const raw = env[DESKTOP_ENV]?.trim() ?? '';
  if (raw === '') return false;
  if (raw === '1') return true;
  throw new DesktopConfigError([`${DESKTOP_ENV} must be 1 or unset`]);
}

function desktopProfile(env: NodeJS.ProcessEnv): DesktopProfile | null {
  const raw = env[DESKTOP_PROFILE_ENV]?.trim() ?? '';
  return (DESKTOP_PROFILES as readonly string[]).includes(raw) ? (raw as DesktopProfile) : null;
}

/** The folder that holds every application's data on this system: the legacy folder's parent. */
function appDataRoot(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (platform === 'win32') return env.APPDATA || path.win32.join(home, 'AppData', 'Roaming');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support');
  return env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share');
}

function joinFor(platform: NodeJS.Platform, ...parts: string[]): string {
  return platform === 'win32' ? path.win32.join(...parts) : path.posix.join(...parts);
}

/** The data folder `npm start` uses when nothing moves it: what a desktop process may never reach. */
export function legacyDataDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  return joinFor(platform, appDataRoot(platform, env, home), platform === 'darwin' || platform === 'win32' ? LEGACY_NAMESPACE : LEGACY_LINUX_DIR);
}

/**
 * A desktop profile's data folder when APPLYPACK_DATA_DIR does not move it. On Windows it is under LOCALAPPDATA: a
 * database and a key bound to one machine must not follow a roaming profile to another. The legacy install stays where it is.
 */
function desktopDataDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string, profile: DesktopProfile): string {
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), DESKTOP_DATA_DIRS[profile]);
  return joinFor(platform, appDataRoot(platform, env, home), DESKTOP_DATA_DIRS[profile]);
}

/**
 * Every data folder an install keeps when nothing moves it: the legacy `npm start`
 * one and each desktop profile's. A drill may never reach any of them (ADR 1070).
 */
export function installDataDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  return [legacyDataDir(platform, env, home), ...DESKTOP_PROFILES.map((p) => desktopDataDir(platform, env, home, p))];
}

/**
 * The Keychain service this process uses. Desktop mode: its profile's, never
 * a fallback to anything else (a missing profile throws). Otherwise the one
 * APPLYPACK_KEYCHAIN_SERVICE names, else the legacy install's, as before.
 */
export function keychainServiceFor(env: NodeJS.ProcessEnv): string {
  if (desktopMode(env)) {
    const profile = desktopProfile(env);
    if (!profile) throw new DesktopConfigError([`${DESKTOP_PROFILE_ENV} must be ${DESKTOP_PROFILES.join(' or ')}`]);
    return DESKTOP_KEYCHAIN_SERVICES[profile];
  }
  return env[KEYCHAIN_SERVICE_ENV]?.trim() || LEGACY_NAMESPACE;
}

/**
 * The desktop profile's own data folder when desktop mode leaves
 * APPLYPACK_DATA_DIR unset; null outside desktop mode. `data-dir.ts` asks it,
 * so no desktop process falls back to the legacy folder.
 */
export function desktopDefaultDataDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string | null {
  if (!desktopMode(env)) return null;
  const profile = desktopProfile(env);
  if (!profile) throw new DesktopConfigError([`${DESKTOP_PROFILE_ENV} must be ${DESKTOP_PROFILES.join(' or ')}`]);
  return desktopDataDir(platform, env, home, profile);
}

/**
 * What the isolation check may ask the file system: the real path of what
 * exists, and whether a name is itself a link. Injected by the tests; the
 * process's own `fs` otherwise.
 */
export interface PathProbe {
  realpath(target: string): string;
  /** Null when nothing exists by that name, not even a dangling link. */
  lstat(target: string): { symlink: boolean; directory: boolean } | null;
}

/** The file system could not answer about a path; the check fails closed on it. */
class PathInspectionError extends Error {}

/** The reason a file system error gives, in words; anything it does not explain is a refusal too. */
function inspectionFailure(err: unknown): PathInspectionError {
  const code = (err as NodeJS.ErrnoException).code;
  return new PathInspectionError(code === 'ENOTDIR' ? 'a part of the path is a file, not a folder' : 'the file system did not answer about it');
}

const nodeProbe: PathProbe = {
  realpath: (target) => fs.realpathSync.native(target),
  lstat: (target) => {
    try {
      const st = fs.lstatSync(target, { throwIfNoEntry: false });
      return st ? { symlink: st.isSymbolicLink(), directory: st.isDirectory() } : null;
    } catch (err) {
      throw inspectionFailure(err);
    }
  },
};

/**
 * A path as the file system will open it: every part that exists replaced by
 * its real path (links followed, case and aliases as the disk has them), and
 * the parts a first run has yet to create kept as written. A name that exists
 * only as a dangling link, or a file where a folder is needed, is not a path
 * anything may be created under, and neither is an error the probe could not
 * explain: both fail closed.
 */
function canonicalPath(target: string, platform: NodeJS.Platform, probe: PathProbe | null): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let current = p.resolve(target);
  if (!probe) return current;
  const missing: string[] = [];
  for (;;) {
    try {
      return p.join(probe.realpath(current), ...missing.reverse());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw inspectionFailure(err);
      // Gone, or a link to nothing: a dangling link would make mkdir create the folder where it points.
      if (probe.lstat(current)) throw new PathInspectionError('a part of the path is a link to nothing');
      const parent = p.dirname(current);
      if (parent === current) return p.join(current, ...missing.reverse());
      missing.push(p.basename(current));
      current = parent;
    }
  }
}

/** Two canonical paths compared as the file system compares names: case-blind where it is, one Unicode form. */
function samePlace(a: string, b: string, platform: NodeJS.Platform): { same: boolean; inside: boolean; contains: boolean } {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (s: string) => {
    const r = p.resolve(s).normalize('NFC');
    return platform === 'linux' ? r : r.toLowerCase();
  };
  const [x, y] = [norm(a), norm(b)];
  const sep = p.sep;
  return { same: x === y, inside: x.startsWith(`${y}${sep}`), contains: y.startsWith(`${x}${sep}`) };
}

const overlaps = (r: { same: boolean; inside: boolean; contains: boolean }): boolean => r.same || r.inside || r.contains;

export interface IsolationContext {
  platform: NodeJS.Platform;
  home: string;
  /** True in the worker and the dashboard the launcher started: they are handed its database URL. */
  underLauncher: boolean;
  /** Whether this process runs on the app's own Electron binary (`postgres-setup.ts:packagedRuntime`). */
  packaged?: boolean;
  /**
   * How the file system is asked about the data folder. Absent: this
   * process's own, when `platform` is the one it runs on; a check for
   * another system's paths compares them as written.
   */
  probe?: PathProbe | null;
}

function probeFor(ctx: IsolationContext): PathProbe | null {
  if (ctx.probe !== undefined) return ctx.probe;
  return ctx.platform === process.platform ? nodeProbe : null;
}

export interface DesktopConfig {
  profile: DesktopProfile;
  dataDir: string;
  keychainService: string;
}

/**
 * Every reason this environment may not run, in desktop mode or not. Desktop:
 * a profile is named; the data folder and the Keychain service are that
 * profile's own, never the legacy install's or the other profile's; nothing
 * a desktop process must not inherit is set; the secrets are kept, not held
 * in memory. Not desktop: nothing points at a desktop namespace — `npm start`
 * as it is configured today has nothing to answer for.
 */
export function isolationProblems(env: NodeJS.ProcessEnv, ctx: IsolationContext): string[] {
  const problems: string[] = [];
  const service = env[KEYCHAIN_SERVICE_ENV]?.trim() ?? '';
  const override = env[DATA_DIR_ENV]?.trim() ?? '';
  const p = ctx.platform === 'win32' ? path.win32 : path.posix;

  if (service && !KEYCHAIN_SERVICE_SHAPE.test(service)) {
    problems.push(`${KEYCHAIN_SERVICE_ENV} may hold letters, digits, dots, dashes and underscores only`);
  }

  if (!desktopMode(env)) {
    const desktopServices = Object.values(DESKTOP_KEYCHAIN_SERVICES).map((s) => s.toLowerCase());
    if (service && desktopServices.includes(service.toLowerCase())) {
      problems.push(`${KEYCHAIN_SERVICE_ENV} names a desktop app's Keychain service; only the desktop app may use it`);
    }
    if (override && Object.values(DESKTOP_DATA_DIRS).some((name) => p.basename(p.resolve(override)).toLowerCase() === name.toLowerCase())) {
      problems.push(`${DATA_DIR_ENV} is a desktop app's data folder; only the desktop app may use it`);
    }
    // The same through links: npm start's folder, moved or not, may not lead into a desktop app's.
    const probe = probeFor(ctx);
    try {
      const mine = canonicalPath(override || legacyDataDir(ctx.platform, env, ctx.home), ctx.platform, probe);
      for (const profile of DESKTOP_PROFILES) {
        const theirs = canonicalPath(desktopDataDir(ctx.platform, env, ctx.home, profile), ctx.platform, probe);
        if (overlaps(samePlace(mine, theirs, ctx.platform))) problems.push(`the data folder leads into the ${profile} desktop app's data folder`);
      }
      if (Object.values(DESKTOP_DATA_DIRS).some((name) => p.basename(mine).normalize('NFC').toLowerCase() === name.toLowerCase())) {
        problems.push(`the data folder leads into a desktop app's data folder`);
      }
    } catch (err) {
      if (!(err instanceof PathInspectionError)) throw err;
      problems.push(`the data folder could not be checked: ${err.message}`);
    }
    if (env[DESKTOP_PROFILE_ENV]?.trim()) problems.push(`${DESKTOP_PROFILE_ENV} is set, but ${DESKTOP_ENV} is not`);
    return [...new Set(problems)];
  }

  // A Prisma variable that swaps the engine, its kind, its download or its schema is refused first, before any folder is looked at.
  const prisma = prismaOverrideProblems(env);
  if (prisma.length > 0) return [...problems, ...prisma];

  const profile = desktopProfile(env);
  if (!profile) {
    problems.push(`${DESKTOP_PROFILE_ENV} must be ${DESKTOP_PROFILES.join(' or ')}`);
    return problems;
  }
  const other: DesktopProfile = profile === 'production' ? 'development' : 'production';

  for (const name of DESKTOP_FORBIDDEN_ENV) {
    if (name === 'DATABASE_URL' && ctx.underLauncher) continue;
    if (env[name]?.trim()) problems.push(`${name} is set; a desktop process takes no credentials, outside database or AI engine from its environment`);
  }
  // The launcher hands its children the URL of the database it started on this machine; nothing else is accepted.
  if (ctx.underLauncher && env.DATABASE_URL?.trim() && !/^postgres(?:ql)?:\/\/[^@/]+@127\.0\.0\.1:\d+\//.test(env.DATABASE_URL.trim())) {
    problems.push('DATABASE_URL is not the database the launcher started on this machine');
  }

  // The dashboard listens on 127.0.0.1 at a port the system hands out (ADR 1064, P1-2); anything else is refused.
  const webHost = env.WEB_HOST?.trim() ?? '';
  if (webHost && webHost !== '127.0.0.1') problems.push('WEB_HOST may only be 127.0.0.1 in desktop mode');
  const webPort = env.WEB_PORT?.trim() ?? '';
  if (webPort && webPort !== '0') problems.push('WEB_PORT may only be 0 in desktop mode: the system hands the dashboard a free port');

  const store = env[SECRET_STORE_ENV]?.trim().toLowerCase() ?? '';
  if (store === 'memory') problems.push(`${SECRET_STORE_ENV}=memory would lose every key at the next start`);
  else if (store && store !== 'keychain' && store !== 'file' && store !== 'sealed') problems.push(`${SECRET_STORE_ENV} must be keychain, file or sealed`);
  // The Windows app never keeps a secret in the clear: there is no other store to fall back to.
  else if (ctx.platform === 'win32' && ctx.packaged && store !== 'sealed') problems.push(`${SECRET_STORE_ENV} must be sealed in the Windows app; it keeps no secret unprotected`);

  const expectedService = DESKTOP_KEYCHAIN_SERVICES[profile];
  if (service && service !== expectedService) {
    problems.push(
      service.toLowerCase() === LEGACY_NAMESPACE.toLowerCase()
        ? `${KEYCHAIN_SERVICE_ENV} is the legacy install's Keychain service`
        : service === DESKTOP_KEYCHAIN_SERVICES[other]
          ? `${KEYCHAIN_SERVICE_ENV} is the ${other} desktop app's Keychain service`
          : `${KEYCHAIN_SERVICE_ENV} must be ${expectedService} for the ${profile} desktop app`,
    );
  }

  const dataDir = override || desktopDataDir(ctx.platform, env, ctx.home, profile);
  if (!p.isAbsolute(dataDir)) problems.push(`${DATA_DIR_ENV} must be an absolute path`);
  if (p.basename(p.resolve(dataDir)) !== DESKTOP_DATA_DIRS[profile]) {
    problems.push(`the ${profile} desktop app's data folder must be named "${DESKTOP_DATA_DIRS[profile]}"`);
  }
  // Compared as the file system will open them, links followed on both sides: a name can be an alias for another folder.
  const probe = probeFor(ctx);
  try {
    const own = probe?.lstat(p.resolve(dataDir));
    if (own?.symlink) problems.push('the data folder is a link; it must be a real folder');
    else if (own && !own.directory) problems.push('the data folder is a file, not a folder');
    const mine = canonicalPath(dataDir, ctx.platform, probe);
    if (p.basename(mine).normalize('NFC') !== DESKTOP_DATA_DIRS[profile]) {
      problems.push(`the data folder leads somewhere not named "${DESKTOP_DATA_DIRS[profile]}"`);
    }
    if (overlaps(samePlace(mine, canonicalPath(legacyDataDir(ctx.platform, env, ctx.home), ctx.platform, probe), ctx.platform))) {
      problems.push(`the data folder is, or overlaps, the legacy install's data folder`);
    }
    if (overlaps(samePlace(mine, canonicalPath(desktopDataDir(ctx.platform, env, ctx.home, other), ctx.platform, probe), ctx.platform))) {
      problems.push(`the data folder is, or overlaps, the ${other} desktop app's data folder`);
    }
  } catch (err) {
    if (!(err instanceof PathInspectionError)) throw err;
    problems.push(`the data folder could not be checked: ${err.message}`);
  }
  return [...new Set(problems)];
}

/** The desktop configuration this environment resolves to, or a DesktopConfigError naming every problem. */
export function resolveDesktopConfig(env: NodeJS.ProcessEnv, ctx: IsolationContext): DesktopConfig {
  const problems = isolationProblems(env, ctx);
  if (problems.length > 0) throw new DesktopConfigError(problems);
  const profile = desktopProfile(env)!;
  return {
    profile,
    dataDir: env[DATA_DIR_ENV]?.trim() || desktopDataDir(ctx.platform, env, ctx.home, profile),
    keychainService: DESKTOP_KEYCHAIN_SERVICES[profile],
  };
}

/** Throws a DesktopConfigError when this environment may not run; nothing else. Called before any database or secret store. */
export function assertIsolation(env: NodeJS.ProcessEnv, ctx: IsolationContext): void {
  const problems = isolationProblems(env, ctx);
  if (problems.length > 0) throw new DesktopConfigError(problems);
}
