import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { localPaths } from './data-dir';
import { LOCAL_DB_USER, PREFERRED_PORT, databaseUrl, isSealedDbState, openDbState, parseDbState, sealDbState, type DbState } from './db-state';
import { scramVerifier } from '../secrets/seal';
import { pgPathVerdict, plainPath, unicodePathMessage } from './pg-paths';
import { linkFolderPath, linkFolderVerdict, linkRefusalMessage, parseAclAnswer, samePathText, sidFromWhoami, type LinkFolderFacts, type LinkName } from './pg-links';
import {
  CONF_LINES,
  NO_ANSWER,
  binaries,
  firstLinePid,
  initdbArgs,
  lastLines,
  leftoverAction,
  pgCtlStartArgs,
  pgCtlStopArgs,
  packagedRuntime,
  platformPackage,
  symlinkAction,
  type PgBinaries,
  type ProcessLookup,
} from './postgres-setup';

/*
 * The built-in database's I/O (ADR 0054): find the binaries, create the
 * cluster once, clear what a killed run left, start and stop it with pg_ctl.
 * The decisions live in postgres-setup.ts.
 */

const execFileAsync = promisify(execFile);
const PASSWORD_BYTES = 32;
const LOG_LINES_ON_FAILURE = 15;
const COMMAND_LOOKUP_TIMEOUT_MS = 15_000;
/** PowerShell's cold start on a busy machine; the lookup is asked again once before the start stops. */
const SHORT_PATH_TIMEOUT_MS = 60_000;
const SHORT_PATH_ATTEMPTS = 2;
const COMMAND_LOOKUP_ATTEMPTS = 2;
/** `ps -p <pid>` exits with this when there is no such process. */
const PS_NO_SUCH_PROCESS = 1;
const REACH_TIMEOUT_MS = 5_000;
const DEFAULT_POSTGRES_PORT = 5432;

/** A failure the person at the terminal can act on; the message says how. */
export class LocalDatabaseError extends Error {}

export interface LocalDatabase {
  url: string;
  stop(): Promise<void>;
}

type LocalPaths = ReturnType<typeof localPaths>;

const SymlinkListSchema = z.array(z.object({ source: z.string(), target: z.string() }));

/** For the Unicode-path drill only: the Postgres package copied elsewhere. */
export interface StartOptions {
  packageRoot?: string;
}

/**
 * `key`: a Windows desktop profile's protection key. With one, the database's
 * password is never on disk in the clear: db.json holds it sealed, and initdb is
 * given its verifier. Without one, as `npm start` and macOS have always had it.
 */
export async function startLocalDatabase(dataDir: string, key?: Buffer, options: StartOptions = {}): Promise<LocalDatabase> {
  if (process.platform !== 'win32' && process.getuid?.() === 0) {
    throw new LocalDatabaseError('Postgres does not run as root. Start Renaski as your normal user, or use Docker on a server.');
  }
  const pkg = platformPackage(process.platform, process.arch);
  if (!pkg) {
    throw new LocalDatabaseError(
      `There is no built-in database for ${process.platform}-${process.arch}. Set DATABASE_URL in .env to a Postgres 16 of your own.`,
    );
  }
  const root = options.packageRoot ?? packageRoot(pkg);
  repairSymlinks(root);
  const paths = localPaths(dataDir);
  fs.mkdirSync(path.dirname(paths.postgresLog), { recursive: true });
  // What Postgres is given on its command line; Node keeps the long paths (pg-paths.ts). Asked before anything is made.
  const bins = binaries(await pgPath(root, 'pkg'), process.platform);
  const argPaths = localPaths(await pgPath(dataDir, 'data'));

  const clusterExists = fs.existsSync(path.join(paths.pgdata, 'PG_VERSION'));
  let state = readState(paths.state, key);
  if (!state && clusterExists) {
    // A new password would not open the database the old one created.
    throw new LocalDatabaseError(
      `${paths.state} is missing or unreadable, and the database it describes exists. Put db.json back from a backup, or move the ${paths.pgdata} folder away to start with an empty database.`,
    );
  }
  state ??= await createState(paths.state, key);
  if (!clusterExists) await createCluster(bins, paths, argPaths, state, key !== undefined);
  await clearLeftover(bins.pgCtl, paths.pgdata, argPaths.pgdata);
  if (!(await portIsFree(state.port))) {
    state.port = await anyFreePort();
    writeState(paths.state, state, key);
  }

  const started = await run(bins.pgCtl, pgCtlStartArgs(argPaths.pgdata, argPaths.postgresLog, state.port));
  if (started.code !== 0) {
    throw new LocalDatabaseError(
      `The built-in database did not start. The end of ${paths.postgresLog}:\n\n${lastLines(readText(paths.postgresLog), LOG_LINES_ON_FAILURE)}`,
    );
  }
  return {
    url: databaseUrl(state),
    stop: async () => {
      await run(bins.pgCtl, pgCtlStopArgs(argPaths.pgdata));
    },
  };
}

/** One look at a process: its command line, null when the system says there is none, `NO_ANSWER` when it said nothing in time. */
async function lookOnce(pid: number): Promise<ProcessLookup> {
  try {
    const { stdout } =
      process.platform === 'win32'
        ? await execFileAsync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
            { timeout: COMMAND_LOOKUP_TIMEOUT_MS, windowsHide: true },
          )
        : await execFileAsync('ps', ['-o', 'command=', '-p', String(pid)], { timeout: COMMAND_LOOKUP_TIMEOUT_MS });
    const line = stdout.trim();
    return line.length > 0 ? line : null;
  } catch (err) {
    // `ps` exits 1 when no such process exists: that is an answer. A look that was killed at its limit, or
    // a tool that could not be run at all, is not.
    const failure = err as { code?: unknown; killed?: boolean };
    return process.platform !== 'win32' && failure.code === PS_NO_SUCH_PROCESS && failure.killed !== true ? null : NO_ANSWER;
  }
}

/**
 * The command line of a running process, null when there is none, or
 * `NO_ANSWER` when two looks in a row got nothing in time — PowerShell on a
 * busy Windows machine can take longer than its limit, and "no answer" is not
 * "no process" (postgres-setup.ts).
 */
export async function commandLineOf(pid: number): Promise<ProcessLookup> {
  for (let attempt = 1; ; attempt++) {
    const found = await lookOnce(pid);
    if (found !== NO_ANSWER || attempt >= COMMAND_LOOKUP_ATTEMPTS) return found;
  }
}

/**
 * A folder as Postgres can be given it on Windows: as it stands when it is plain
 * ASCII, else its short (8.3) path, held to opening the same folder, else this
 * account's own junction to it (pg-links.ts, ADR 1076). Nothing is changed on the
 * system to get one: no setting, no Administrator right; when none is safe the
 * start stops before anything of the database is made.
 */
async function pgPath(dir: string, link: LinkName): Promise<string> {
  if (process.platform !== 'win32' || plainPath(dir)) return dir;
  const probe = await windowsShortPath(dir);
  const short = probe.path;
  const verdict = pgPathVerdict(dir, short, short !== null && sameFolder(dir, short));
  if (verdict.ok) return verdict.path;
  if (verdict.reason !== 'no-short-name') throw new LocalDatabaseError(unicodePathMessage(dir, verdict.reason, probe.error));
  return junctionTo(dir, link);
}

/** The junction `link` in this account's link folder, made or checked so that it opens `dir`. */
async function junctionTo(dir: string, name: LinkName): Promise<string> {
  const sid = await currentSid();
  const folder = sid === null ? null : linkFolderPath(process.env.PROGRAMDATA, sid);
  if (sid === null || folder === null) throw new LocalDatabaseError(linkRefusalMessage(dir, '', 'no-folder', 'no plain ProgramData folder or account SID'));
  let verdict = linkFolderVerdict(await readLinkFolder(folder), sid, { [name]: dir });
  if (verdict.kind === 'absent') {
    await makeLinkFolder(folder, sid, dir);
    verdict = linkFolderVerdict(await readLinkFolder(folder), sid, { [name]: dir });
    if (verdict.kind !== 'ours') throw new LocalDatabaseError(linkRefusalMessage(dir, folder, 'not-made', verdict.kind === 'refuse' ? verdict.detail : 'it did not appear'));
  }
  if (verdict.kind === 'refuse') throw new LocalDatabaseError(linkRefusalMessage(dir, folder, verdict.reason, verdict.detail));
  if (verdict.kind !== 'ours') throw new LocalDatabaseError(linkRefusalMessage(dir, folder, 'not-made'));
  const link = path.win32.join(folder, name);
  try {
    if (verdict.replace.includes(name)) removeJunction(link);
    if (verdict.make.includes(name) || verdict.replace.includes(name)) fs.symlinkSync(dir, link, 'junction');
  } catch (err) {
    throw new LocalDatabaseError(linkRefusalMessage(dir, folder, 'not-made', err instanceof Error ? err.message : String(err)));
  }
  // Read back: the link names the folder, and opening it opens the very same folder.
  const target = readLinkTarget(link);
  if (target === null || !samePathText(target, dir) || !sameFolder(dir, link)) {
    throw new LocalDatabaseError(linkRefusalMessage(dir, folder, 'not-made', `${link} does not lead to the data it should`));
  }
  return link;
}

/** A junction removed as a link, never what it leads to: the call fails on anything that is not one. */
function removeJunction(link: string): void {
  if (!fs.lstatSync(link).isSymbolicLink()) throw new Error(`${link} is not a junction`);
  fs.rmdirSync(link);
}

function readLinkTarget(link: string): string | null {
  try {
    return fs.lstatSync(link).isSymbolicLink() ? fs.readlinkSync(link) : null;
  } catch {
    return null;
  }
}

/** This account's SID, as `whoami` writes it. */
async function currentSid(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { timeout: COMMAND_LOOKUP_TIMEOUT_MS, windowsHide: true, encoding: 'latin1' });
    return sidFromWhoami(stdout);
  } catch {
    return null;
  }
}

/** Made by this account, with permissions of its own for it and SYSTEM only. Never over a folder that is there. */
async function makeLinkFolder(folder: string, sid: string, dir: string): Promise<void> {
  try {
    fs.mkdirSync(folder);
    await execFileAsync('icacls.exe', [folder, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'], {
      timeout: SHORT_PATH_TIMEOUT_MS,
      windowsHide: true,
    });
    // An elevated account's new folder can be owned by the Administrators group: the owner is made this account.
    await execFileAsync('icacls.exe', [folder, '/setowner', `*${sid}`], { timeout: SHORT_PATH_TIMEOUT_MS, windowsHide: true });
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown };
    // Made by someone else meanwhile: the verdict that follows refuses it.
    if (e.code === 'EEXIST') return;
    const said = typeof e.stdout === 'string' ? e.stdout : err instanceof Error ? err.message : String(err);
    throw new LocalDatabaseError(linkRefusalMessage(dir, folder, 'not-made', said));
  }
}

/** The entries through Node, the owner and permissions through Windows' own ACL; the path rides in the environment. */
/**
 * The environment for Windows PowerShell 5.1 with no PSModulePath: one inherited from
 * PowerShell 7 (a pwsh terminal, a CI step) makes it load PowerShell 7's modules and fail,
 * and with none it uses its own. The ACL itself is read through .NET, never Get-Acl.
 */
function windowsPowerShellEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PSMODULEPATH') delete env[key];
  return env;
}

async function readLinkFolder(folder: string): Promise<LinkFolderFacts> {
  const none: LinkFolderFacts = { exists: false, link: false, owner: null, protectedAcl: false, allowed: [], children: [] };
  const st = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (!st) return none;
  if (st.isSymbolicLink() || !st.isDirectory()) return { ...none, exists: true, link: true };
  const children = fs.readdirSync(folder).map((name) => {
    const target = readLinkTarget(path.win32.join(folder, name));
    return { name, junction: target !== null, target };
  });
  let acl: ReturnType<typeof parseAclAnswer> = null;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$a = (New-Object IO.DirectoryInfo $env:RENASKI_LINK_FOLDER).GetAccessControl(); $s = [Security.Principal.SecurityIdentifier]; " +
          "$o = @{ owner = $a.GetOwner($s).Value; protected = $a.AreAccessRulesProtected; allow = @($a.GetAccessRules($true, $true, $s) | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Value }) }; " +
          '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($o | ConvertTo-Json -Compress)))',
      ],
      { timeout: SHORT_PATH_TIMEOUT_MS, windowsHide: true, env: windowsPowerShellEnv({ RENASKI_LINK_FOLDER: folder }) },
    );
    acl = parseAclAnswer(Buffer.from(stdout.trim(), 'base64').toString('utf8'));
  } catch {
    acl = null;
  }
  // An ACL Windows would not show is not one to trust.
  return { exists: true, link: false, owner: acl?.owner ?? null, protectedAcl: acl?.protectedAcl ?? false, allowed: acl?.allowed ?? [], children };
}

/**
 * Windows' own answer, through the Scripting runtime; the folder rides in the
 * environment, never in a command line. The answer comes back as base64 of its
 * UTF-8 bytes: a child started without a console (windowsHide) cannot set
 * PowerShell's output encoding, and its default code page would turn letters into "?".
 */
export async function windowsShortPath(dir: string): Promise<{ path: string | null; error?: string }> {
  let last: { path: string | null; error?: string } = { path: null };
  for (let attempt = 1; attempt <= SHORT_PATH_ATTEMPTS; attempt++) {
    last = await shortPathOnce(dir);
    if (last.path !== null) return last;
  }
  return last;
}

async function shortPathOnce(dir: string): Promise<{ path: string | null; error?: string }> {
  const started = Date.now();
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:RENASKI_SHORT_PATH_OF).ShortPath))',
      ],
      { timeout: SHORT_PATH_TIMEOUT_MS, windowsHide: true, env: { ...process.env, RENASKI_SHORT_PATH_OF: dir } },
    );
    const answer = Buffer.from(stdout.trim(), 'base64').toString('utf8');
    return answer.length > 0 ? { path: answer } : { path: null, error: 'Windows gave an empty answer' };
  } catch (err) {
    const e = err as { stderr?: unknown; code?: unknown; signal?: unknown; killed?: unknown };
    const said = typeof e.stderr === 'string' && e.stderr.trim() ? `: ${e.stderr.trim().replace(/\s+/g, ' ').slice(0, 400)}` : '';
    const how = `exit ${String(e.code ?? '?')}${e.signal ? `, signal ${String(e.signal)}` : ''}${e.killed ? ', stopped at the time limit' : ''}, after ${Date.now() - started} ms`;
    return { path: null, error: `PowerShell's short-path lookup failed (${how})${said}` };
  }
}

/** The same folder: the same final path and the same file id, read through both names. */
function sameFolder(long: string, short: string): boolean {
  try {
    const a = fs.statSync(long, { bigint: true });
    const b = fs.statSync(short, { bigint: true });
    return (
      a.isDirectory() &&
      a.dev === b.dev &&
      a.ino === b.ino &&
      fs.realpathSync.native(long).toLowerCase() === fs.realpathSync.native(short).toLowerCase()
    );
  } catch {
    return false;
  }
}

/** Whether a process with this number exists at all: no tool is asked, the system call answers. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // No permission to signal it means it is there.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The package exports dist/index.js; its binaries sit in native/ beside dist/. */
function packageRoot(pkg: string): string {
  const rootFrom = (base: string) => path.resolve(path.dirname(require.resolve(pkg, { paths: [base] })), '..');
  try {
    return rootFrom(__dirname);
  } catch {
    try {
      // npm nests it under embedded-postgres when it cannot hoist it.
      return rootFrom(path.dirname(require.resolve('embedded-postgres')));
    } catch {
      throw new LocalDatabaseError(`${pkg} is not installed. Run npm install again in the Renaski folder.`);
    }
  }
}

/**
 * npm tarballs cannot hold symlinks, so the binary package recreates its
 * library links in a postinstall script — which pnpm and ignore-scripts skip,
 * and which npm says it will stop running unreviewed. Without the links
 * Postgres cannot load its own libraries.
 */
function repairSymlinks(root: string): void {
  const listFile = path.join(root, 'native', 'pg-symlinks.json');
  if (!fs.existsSync(listFile)) return;
  const links = SymlinkListSchema.parse(JSON.parse(fs.readFileSync(listFile, 'utf8')));
  // Looked for first, written only after: a packaged app never writes inside its own bundle (ADR 1064, B3).
  const missing = links.filter(({ target }) => !fs.lstatSync(path.join(root, target), { throwIfNoEntry: false }));
  const action = symlinkAction(missing.length, packagedRuntime(process.versions));
  if (action === 'refuse') {
    throw new LocalDatabaseError(
      `This copy of Renaski is missing ${missing.length} of its database's library links, and an installed app does not repair its own files. Reinstall Renaski.`,
    );
  }
  for (const { source, target } of missing) {
    const link = path.join(root, target);
    fs.symlinkSync(path.relative(path.dirname(link), path.join(root, source)), link);
  }
}

function readState(file: string, key: Buffer | undefined): DbState | null {
  const text = readText(file);
  if (!text) return null;
  if (!key) {
    if (isSealedDbState(text)) throw new LocalDatabaseError(`${file} belongs to the Renaski app, and its password opens only inside it.`);
    return parseDbState(text);
  }
  // A password that has been on disk in the clear is not adopted: sealing it now would not take it back.
  if (parseDbState(text)) throw new LocalDatabaseError(`${file} holds an unprotected database password, which the Windows app does not use. Nothing was changed.`);
  try {
    return openDbState(text, key);
  } catch {
    throw new LocalDatabaseError(`The database password in ${file} does not open: the file was changed, or its protection key is another one. Nothing was changed.`);
  }
}

/** Written beside and renamed over, so a crash never leaves half a db.json. */
function writeState(file: string, state: DbState, key: Buffer | undefined): void {
  const partial = `${file}.partial`;
  fs.writeFileSync(partial, `${key ? sealDbState(state, key) : JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(partial, file);
}

async function createState(file: string, key: Buffer | undefined): Promise<DbState> {
  const port = (await portIsFree(PREFERRED_PORT)) ? PREFERRED_PORT : await anyFreePort();
  const state: DbState = { port, user: LOCAL_DB_USER, password: randomBytes(PASSWORD_BYTES).toString('base64url') };
  writeState(file, state, key);
  return state;
}

async function createCluster(bins: PgBinaries, paths: LocalPaths, argPaths: LocalPaths, state: DbState, verifierOnly: boolean): Promise<void> {
  const existed = fs.existsSync(paths.pgdata);
  fs.writeFileSync(paths.initdbPassword, `${verifierOnly ? scramVerifier(state.password) : state.password}\n`, { mode: 0o600 });
  try {
    const result = await run(bins.initdb, initdbArgs(argPaths.pgdata, state.user, argPaths.initdbPassword, process.platform), true);
    if (result.code !== 0) {
      // A half-made folder would stop every later attempt; one this run did not make is not ours to delete.
      if (!existed) fs.rmSync(paths.pgdata, { recursive: true, force: true });
      throw new LocalDatabaseError(`Could not create the built-in database:\n\n${lastLines(result.stderr, LOG_LINES_ON_FAILURE)}`);
    }
  } finally {
    fs.rmSync(paths.initdbPassword, { force: true });
  }
  fs.appendFileSync(path.join(paths.pgdata, 'postgresql.conf'), CONF_LINES);
}

/** `pgdata` is read here; `argData` is what Postgres was given, so its command line names that one. */
async function clearLeftover(pgCtl: string, pgdata: string, argData: string): Promise<void> {
  const pidFile = path.join(pgdata, 'postmaster.pid');
  const text = readText(pidFile);
  if (!text) return;
  const pid = firstLinePid(text);
  const action = leftoverAction(pid, pid === null ? null : await commandLineOf(pid), argData, pid !== null && pidAlive(pid));
  if (action === 'unsure') {
    throw new LocalDatabaseError(
      `Could not tell whether process ${pid}, named in ${pidFile}, is this folder's database: the system did not answer in time. ` +
        'Try again in a moment. If nothing of Renaski is running, delete that file and start again.',
    );
  }
  if (action === 'stop') await run(pgCtl, pgCtlStopArgs(argData));
  else fs.rmSync(pidFile, { force: true });
}

/** Whether anything accepts a TCP connection where a DATABASE_URL points. */
export function databaseAnswers(url: string): Promise<{ answers: boolean; where: string }> {
  let host = 'localhost';
  let port = DEFAULT_POSTGRES_PORT;
  try {
    const parsed = new URL(url);
    host = parsed.hostname || host;
    port = Number(parsed.port) || port;
  } catch {
    // Prisma reports a malformed URL in its own words.
  }
  const where = `${host}:${port}`;
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (answers: boolean) => {
      socket.destroy();
      resolve({ answers, where });
    };
    socket.setTimeout(REACH_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export function portIsFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

function anyFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Resolves on 'exit', not 'close': on Windows the server pg_ctl starts can
 * inherit a pipe and hold it open for its whole life. pg_ctl writes its own
 * news to the log, so only initdb's stderr is kept.
 */
function run(command: string, args: string[], keepStderr = false): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', keepStderr ? 'pipe' : 'ignore'], windowsHide: true });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => resolve({ code: null, stderr: err.message }));
    child.on('exit', (code) => resolve({ code, stderr }));
  });
}
