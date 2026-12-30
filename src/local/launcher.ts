import { fork, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDirFor, localPaths } from './data-dir';
import { DesktopConfigError, resolveDesktopConfig } from './desktop-mode';
import { loadEnvironment } from './environment';
import { MasterKeyError, SEALED_STORE, answerKeyRequests, armMasterKey, masterKey } from '../secrets/master-key';
import { DESKTOP_HOST, newDesktopToken } from '../web/desktop-access';
import { LocalDatabaseError, commandLineOf, databaseAnswers, pidAlive, portIsFree, startLocalDatabase, type LocalDatabase } from './postgres';
import { firstLinePid } from './postgres-setup';
import { MAX_RESTARTS, childExecArgv, isLauncherMessage, lockFileText, lockHolder, lockScript, restartDecision, type LauncherMessage } from './supervise';
import { PRE_UPGRADE_KEEP, judgeMigrations, preUpgradeDrop, preUpgradeFile, refusal, type AppliedMigration } from './upgrade-guard';
import { MIGRATE_TIMEOUT_MS, expectedPending, migrateStopMessage, needsSnapshot, parseMigrateReport } from './desktop-migrate-policy';
import { snapshotDay, snapshotFile, snapshotPlan, snapshotsToKeep } from './snapshots';
import { launcherIsolationProblem } from '../test-isolation';

/*
 * `npm start` (ADR 0054): the built-in database, then the worker, then the
 * dashboard — the two processes compose runs (ADR 0002), started in order and
 * stopped in reverse. `npm run db` runs the database alone; `npm run stop`
 * asks a running launcher to stop. This file talks to a person at a terminal,
 * so it writes plain lines; the processes it starts log through pino.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const MIN_NODE_MAJOR = 22;
const STOP_POLL_MS = 1_000;
/** The worker waits up to 60 s for an in-flight tick before it exits. */
const CHILD_STOP_GRACE_MS = 70_000;
const STOP_COMMAND_WAIT_MS = 90_000;
/** config.ts's default; the launcher cannot import config before the database URL exists. */
const DEFAULT_WEB_PORT = 4747;

type Paths = ReturnType<typeof localPaths>;

interface Child {
  name: string;
  script: string;
  process: ChildProcess | null;
  ready: boolean;
  crashes: number[];
}

const say = (line = '') => process.stdout.write(`${line}\n`);

/**
 * Desktop mode (ADR 1064, P1-2): this launch's access token, made once here,
 * in memory only. It reaches the dashboard and the app that started this
 * launcher over IPC, never a command line, an environment variable, a file or
 * this terminal. A new launch makes a new one.
 */
let desktopToken: string | null = null;
/** On Windows, the key this profile's secrets are sealed with, handed over by the app (secrets/master-key.ts). In memory only. */
let profileKey: Buffer | undefined;
/** The port the dashboard bound in desktop mode: it binds whatever the system hands it. */
let desktopPort: number | null = null;

/**
 * A note to the Windows desktop app over IPC; nothing on other systems or without the app, so macOS and
 * `npm start` behave as they always have. Calls `then` once the message is out. False when nothing was sent.
 */
function tellWindowsApp(message: LauncherMessage, then?: () => void): boolean {
  if (process.platform !== 'win32' || !desktopToken || typeof process.send !== 'function') return false;
  process.send(message, () => then?.());
  return true;
}

function fail(message: string): never {
  process.stderr.write(`\n${message}\n\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  // The terminal or the app reading this output may be gone (a closed terminal, a killed desktop shell):
  // a write to it must not end the launcher before it has stopped Postgres.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);
  const major = Number(process.versions.node.split('.')[0]);
  if (major < MIN_NODE_MAJOR) {
    fail(`Renaski needs Node.js ${MIN_NODE_MAJOR} or newer, and this is ${process.versions.node}. Install the LTS from https://nodejs.org.`);
  }
  if (process.env.APPLYPACK_SECRET_STORE === SEALED_STORE) armMasterKey();
  // Before the data folder is resolved: APPLYPACK_DATA_DIR may live in .env — except in desktop mode, which reads
  // no .env and refuses, before any folder, database or secret is touched, a configuration that could reach
  // another install's data or credentials (ADR 1064, P1-1). The launcher is never "under a launcher" itself.
  let desktop: boolean;
  try {
    desktop = loadEnvironment({ dotenvPath: path.join(ROOT, '.env'), underLauncher: false });
    if (desktop) {
      const resolved = resolveDesktopConfig(process.env, { platform: process.platform, home: os.homedir(), underLauncher: false });
      // Pinned for every process this one starts: they read the same folder and the same Keychain service.
      process.env.APPLYPACK_DATA_DIR = resolved.dataDir;
      process.env.APPLYPACK_KEYCHAIN_SERVICE = resolved.keychainService;
      desktopToken = newDesktopToken();
    }
  } catch (err) {
    if (err instanceof DesktopConfigError) fail(err.message);
    throw err;
  }
  const dataDir = path.resolve(dataDirFor(process.platform, process.env, os.homedir()));
  const paths = localPaths(dataDir);

  const command = process.argv[2] ?? 'start';
  // Under test isolation the launcher starts nothing, and stops only a scratch folder (src/test-isolation.ts). Path checks only.
  const isolation = launcherIsolationProblem(command, dataDir, os.tmpdir(), process.env, process.platform, os.homedir());
  if (isolation) fail(`test isolation: ${isolation}`);
  if (command === 'stop') return stopRunning(paths);
  if (command !== 'start' && command !== 'db') fail(`Unknown command "${command}". Use npm start, npm run db or npm run stop.`);
  if (process.env.APPLYPACK_SECRET_STORE === SEALED_STORE) {
    // Before any folder or database is made: without the key there is nothing to open and nothing to create.
    try {
      profileKey = await masterKey();
    } catch (err) {
      if (err instanceof MasterKeyError) fail(`Renaski did not start: ${err.message}.`);
      throw err;
    }
  }
  await run(command === 'db', dataDir, paths);
}

async function run(databaseOnly: boolean, dataDir: string, paths: Paths): Promise<void> {
  const ownDatabase = process.env.DATABASE_URL?.trim();
  if (databaseOnly && ownDatabase) fail('DATABASE_URL is set in .env, so there is no built-in database to run.');

  // Resumes and keys live in this folder's database; nobody else on the machine needs to list it.
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  await takeLock(paths);
  // A request the last run never got to act on must not stop this one.
  fs.rmSync(paths.stopRequest, { force: true });
  // Desktop mode binds a port the system hands out (web/desktop-access.ts:desktopListenPlan): nothing to check here.
  if (!databaseOnly && !desktopToken && !(await portIsFree(dashboardPort(), process.env.WEB_HOST?.trim() || '127.0.0.1'))) {
    releaseLock(paths);
    fail(`Port ${dashboardPort()} is taken by another program. Set WEB_PORT in .env to a free one, for example WEB_PORT=${dashboardPort() + 1}.`);
  }
  if (ownDatabase) {
    // Every .env copied from the old .env.example points at localhost:5432.
    const { answers, where } = await databaseAnswers(ownDatabase);
    if (!answers) {
      releaseLock(paths);
      fail(`DATABASE_URL in .env points at ${where}, and nothing answers there. Start that Postgres, or delete the DATABASE_URL line from .env to use Renaski's built-in database.`);
    }
  }
  const firstRun = !ownDatabase && !fs.existsSync(path.join(paths.pgdata, 'PG_VERSION'));
  if (ownDatabase && !databaseOnly) await finishRestore(dataDir, ownDatabase);

  let database: LocalDatabase | null = null;
  if (!ownDatabase) {
    say(firstRun ? 'Creating the database (first run)…' : 'Starting the database…');
    try {
      database = await startLocalDatabase(dataDir, profileKey);
    } catch (err) {
      releaseLock(paths);
      if (err instanceof LocalDatabaseError) fail(err.message);
      throw err;
    }
    // A restore the dashboard staged is made now, with nothing else connected (ADR 1082), and before the guard
    // reads the history: the guard then judges the restored data, exactly as it judges any other.
    if (!databaseOnly) await finishRestore(dataDir, database.url);
    // `db` alone is how a person restores a copy: it must open the very data the guard would refuse.
    if (desktopToken && !databaseOnly) {
      // ADR 1068: the guard, its checked copy, then the migration runner — before the worker or the dashboard
      // may touch a table. Prisma's CLI never runs here.
      const guarded = await guardUpgrade(paths, database);
      const stop = typeof guarded === 'string' ? guarded : await migrateDesktop(database, guarded);
      if (stop) {
        await database.stop();
        releaseLock(paths);
        fail(stop);
      }
    }
    if (!firstRun) await takeSnapshot(paths, database.url);
  }

  const children: Child[] = databaseOnly
    ? []
    : [
        { name: 'worker', script: 'dist/index.js', process: null, ready: false, crashes: [] },
        { name: 'dashboard', script: 'dist/web/server.js', process: null, ready: false, crashes: [] },
      ];
  const env = { ...process.env, DATABASE_URL: ownDatabase || database?.url };
  let stopping = false;

  const stopAll = async (exitCode: number, message?: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    if (message) process.stderr.write(`\n${message}\n`);
    say('\nStopping Renaski…');
    await Promise.all(children.map(stopChild));
    await database?.stop();
    releaseLock(paths);
    say('Stopped.');
    process.exit(exitCode);
  };

  const launch = (child: Child): Promise<void> =>
    new Promise((resolve, reject) => {
      const proc = fork(path.join(ROOT, child.script), [], { cwd: ROOT, env, execArgv: childExecArgv(process.execArgv, process.allowedNodeEnvironmentFlags) });
      child.process = proc;
      child.ready = false;
      answerKeyRequests(proc, profileKey, child.name);
      // The token goes to the dashboard alone, over its IPC channel, before it may listen.
      if (desktopToken && child.name === 'dashboard') {
        const auth: LauncherMessage = { type: 'desktop-auth', token: desktopToken };
        proc.send(auth);
      }
      proc.on('message', (message) => {
        if (!isLauncherMessage(message, 'ready')) return;
        child.ready = true;
        if (desktopToken && child.name === 'dashboard') {
          const port = (message as { port?: unknown }).port;
          if (typeof port !== 'number') {
            reject(new Error('The dashboard did not say which port it bound.'));
            return;
          }
          desktopPort = port;
          // The app that started this launcher learns the address and the token over IPC; a restart sends the new port.
          if (process.send) {
            const ready: LauncherMessage = { type: 'desktop-ready', url: dashboardUrl(), token: desktopToken };
            process.send(ready);
          }
        }
        resolve();
      });
      proc.on('exit', (code, signal) => {
        child.process = null;
        if (stopping) return;
        const how = code === null ? `signal ${signal}` : `exit code ${code}`;
        if (!child.ready) {
          reject(new Error(`The ${child.name} stopped while starting (${how}). What it said is above.`));
          return;
        }
        const decision = restartDecision(child.crashes, Date.now());
        child.crashes.push(Date.now());
        if (!decision.restart) {
          void stopAll(1, `The ${child.name} stopped ${MAX_RESTARTS} times in two minutes. What it said is above — please open an issue with it.`);
          return;
        }
        say(`The ${child.name} stopped (${how}); starting it again in ${decision.delayMs / 1000} s.`);
        setTimeout(() => {
          if (!stopping) launch(child).catch((err: Error) => void stopAll(1, err.message));
        }, decision.delayMs);
      });
    });

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (!stopping) {
        void stopAll(0);
        return;
      }
      // A second Ctrl+C: stop waiting for the worker's tick.
      for (const child of children) child.process?.kill('SIGKILL');
    });
  }
  // Desktop mode (ADR 1064, P1-3): the app that started this launcher is its reason to run. If it goes —
  // closed, crashed, killed — the IPC channel closes, and the worker, the dashboard and Postgres stop with it.
  if (desktopToken && process.send) {
    process.on('disconnect', () => {
      if (!stopping) void stopAll(0, 'The desktop app is gone; stopping.');
    });
  }
  // Also what keeps `npm run db` alive: it has no child to wait on.
  setInterval(() => {
    if (!fs.existsSync(paths.stopRequest)) return;
    if (!stopping) tellWindowsApp({ type: 'stop-requested' });
    void stopAll(0);
  }, STOP_POLL_MS);

  try {
    for (const child of children) await launch(child);
  } catch (err) {
    await stopAll(1, (err as Error).message);
    return;
  }

  const url = dashboardUrl();
  say();
  say(databaseOnly ? '  The database is running; npm run dev, npm run dev:web and the scripts find it.' : `  Renaski is running → ${url}`);
  say(`  Data: ${ownDatabase ? 'the Postgres in DATABASE_URL' : dataDir}`);
  say('  Stop: Ctrl+C here, or npm run stop in another terminal');
  say();
  // A desktop app opens its own window; a browser would have no session cookie.
  if (firstRun && !databaseOnly && !desktopToken) openBrowser(url);
}

/**
 * Runs one of the app's scripts to its end. In desktop mode it is forked, so it
 * has the launcher's IPC channel: that is what `desktop-mode.ts` takes as proof
 * that the `DATABASE_URL` it was handed is the launcher's own (a plain spawn
 * would be refused, as any script run from a terminal is). `npm start` spawns
 * it as before.
 */
function runScript(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stderr: string; stdout: string }> {
  if (!desktopToken) {
    const run = spawnSync(process.execPath, [file, ...args], { cwd: ROOT, env, encoding: 'utf8' });
    return Promise.resolve({ status: run.status, stderr: run.stderr || run.error?.message || '', stdout: run.stdout ?? '' });
  }
  return new Promise((resolve) => {
    let stderr = '';
    let stdout = '';
    const proc = fork(file, args, { cwd: ROOT, env, silent: true, execArgv: childExecArgv(process.execArgv, process.allowedNodeEnvironmentFlags) });
    // The encrypted copy is made with a key from the secret store.
    answerKeyRequests(proc, profileKey, 'script');
    proc.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    proc.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    proc.on('error', (err) => resolve({ status: 1, stderr: err.message, stdout }));
    proc.on('exit', (code) => resolve({ status: code, stderr, stdout }));
  });
}

/**
 * A restore staged on Settings, Your data (ADR 1082), made at the start: a
 * copy of the live data first, then the swap. Without the copy there is no
 * swap; the restore keeps waiting and the start goes on with the data as it is.
 */
async function finishRestore(dataDir: string, databaseUrl: string): Promise<void> {
  if (!fs.existsSync(path.join(dataDir, 'restore', 'pending.json'))) return;
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  const safety = path.join(dataDir, 'backups', `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.jcbk`);
  say('A restore is waiting: copying your current data first…');
  const copy = await runScript(path.join(ROOT, 'dist', 'scripts', 'backup.js'), ['--out', safety], env);
  if (copy.status !== 0) {
    say(`The copy of your current data could not be made (${copy.stderr.trim() || 'no reason given'}), so the restore was not made. Your data is as it was; the restore is still waiting.`);
    return;
  }
  const swap = await runScript(path.join(ROOT, 'dist', 'scripts', 'backup.js'), ['--finish-restore', '--safety', safety], env);
  if (swap.status === 0) say(swap.stdout.trim() || 'Nothing was waiting to be restored.');
  else say(`${swap.stderr.trim() || 'The restore was not made.'} A copy of your current data is in ${safety}.`);
}

/**
 * Desktop mode only (ADR 1064, P1-5): reads what the database says about its
 * history before the worker or the dashboard may change a table. A database a
 * newer version wrote, or one an update left half done, stops the start; one
 * that this version is about to update gets a verified copy first, whatever the
 * day's snapshot says. Returns the reason to stop, or what the migration
 * runner may apply and over which copy (ADR 1068).
 */
async function guardUpgrade(paths: Paths, database: LocalDatabase): Promise<string | Guarded> {
  const env = { ...process.env, DATABASE_URL: database.url };
  const read = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'scripts', 'migration-state.js')], { cwd: ROOT, env, encoding: 'utf8' });
  if (read.status !== 0) return `Renaski could not read the history of your data, so it did not open it. ${(read.stderr || '').trim()}`;
  let rows: AppliedMigration[];
  try {
    rows = JSON.parse(read.stdout) as AppliedMigration[];
  } catch {
    return 'Renaski could not read the history of your data, so it did not open it.';
  }
  const dir = path.join(ROOT, 'prisma', 'migrations');
  const carried = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  const state = judgeMigrations(carried, rows);
  const stop = refusal(state);
  if (stop) return stop;
  const pending = expectedPending(carried, rows);
  if (!needsSnapshot(pending, rows)) return { pending, snapshot: null };

  fs.mkdirSync(paths.snapshots, { recursive: true, mode: 0o700 });
  const target = path.join(paths.snapshots, preUpgradeFile(new Date()));
  const script = path.join(ROOT, 'dist', 'scripts', 'backup.js');
  const made = await runScript(script, ['--out', target], env);
  const checked = made.status === 0 ? await runScript(script, ['--verify', target], env) : made;
  if (checked.status !== 0) {
    fs.rmSync(target, { force: true });
    const why = checked.stderr.trim().split('\n').filter(Boolean).slice(-1)[0] ?? '';
    return `Renaski did not update your data: the copy it keeps before an update could not be made and checked${why ? ` (${why})` : ''}. Nothing was changed.`;
  }
  say(`${pending.length} update${pending.length === 1 ? '' : 's'} to your data ahead; a checked copy was kept first: ${target}`);
  for (const name of preUpgradeDrop(fs.readdirSync(paths.snapshots), PRE_UPGRADE_KEEP)) fs.rmSync(path.join(paths.snapshots, name), { force: true });
  return { pending, snapshot: target };
}

/** What the guard let through: the migrations it expects the runner to apply, and the checked copy kept before them. */
interface Guarded {
  pending: string[];
  snapshot: string | null;
}

/**
 * Desktop mode only (ADR 1068): the migration runner, in a process of its own,
 * in place of `prisma migrate deploy`. It applies only what the guard expected,
 * over the copy just kept. A failure, a refusal or a run past
 * `MIGRATE_TIMEOUT_MS` stops the start; the caller then stops the database,
 * which ends any statement still running, so nothing is half applied. Returns
 * the reason to stop, or null.
 */
async function migrateDesktop(database: LocalDatabase, guarded: Guarded): Promise<string | null> {
  const script = path.join(ROOT, 'dist', 'scripts', 'desktop-migrate.js');
  const args = guarded.snapshot ? ['--snapshot', guarded.snapshot] : [];
  const env = { ...process.env, DATABASE_URL: database.url, RENASKI_EXPECTED_PENDING: JSON.stringify(guarded.pending) };
  const run = await new Promise<{ stdout: string; timedOut: boolean }>((resolve) => {
    let stdout = '';
    let timedOut = false;
    const proc = fork(script, args, { cwd: ROOT, env, silent: true, execArgv: childExecArgv(process.execArgv, process.allowedNodeEnvironmentFlags) });
    answerKeyRequests(proc, profileKey, 'migration');
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, MIGRATE_TIMEOUT_MS);
    proc.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    // What the runner says on stderr is not shown: it may carry a row a failed statement quoted.
    proc.stderr?.resume();
    proc.on('error', () => undefined);
    proc.on('exit', () => {
      clearTimeout(timer);
      resolve({ stdout, timedOut });
    });
  });
  if (run.timedOut) {
    const copy = guarded.snapshot ? ` A checked copy of your data from just before is kept: ${guarded.snapshot}.` : '';
    return `Renaski stopped updating your data: it took longer than ${MIGRATE_TIMEOUT_MS / 60_000} minutes. The step that was running is undone when the database stops.${copy}`;
  }
  const report = parseMigrateReport(run.stdout);
  const stop = migrateStopMessage(report, guarded.snapshot);
  if (stop) return stop;
  if (report.ok && report.applied > 0) say(`Your data is up to date (${report.applied} update${report.applied === 1 ? '' : 's'} applied).`);
  return null;
}

/**
 * Today's encrypted backup (TASKS S6, ADR 1005), taken with the database up
 * and nothing else running yet. One that fails is a warning: the start goes
 * on without it.
 */
async function takeSnapshot(paths: Paths, databaseUrl: string): Promise<void> {
  const existing = fs.existsSync(paths.snapshots) ? fs.readdirSync(paths.snapshots) : [];
  const today = snapshotDay(new Date());
  const plan = snapshotPlan(existing, today, snapshotsToKeep(process.env.APPLYPACK_SNAPSHOTS));
  if (plan.take) {
    const target = path.join(paths.snapshots, snapshotFile(today));
    const run = await runScript(path.join(ROOT, 'dist', 'scripts', 'backup.js'), ['--out', target], { ...process.env, DATABASE_URL: databaseUrl });
    if (run.status !== 0) {
      fs.rmSync(target, { force: true });
      say(`Today's backup could not be made (${run.stderr.trim() || 'no reason given'}); starting without it.`);
      return;
    }
    say(`Today's encrypted backup: ${target}`);
  }
  for (const name of plan.drop) fs.rmSync(path.join(paths.snapshots, name), { recursive: true, force: true });
}

/**
 * One launcher per data folder: a second `npm start` would otherwise stop the
 * first one's database. Created exclusively, so two starts in the same second
 * cannot both win; a lock whose PID is no launcher is what a killed run left.
 */
async function takeLock(paths: Paths): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(paths.lock, lockFileText(process.pid, process.argv[1]), { flag: 'wx' });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const lockText = readText(paths.lock);
    const pid = firstLinePid(lockText);
    const holder = pid === null || pid === process.pid ? 'nobody' : lockHolder(await commandLineOf(pid), pidAlive(pid), lockScript(lockText));
    if (holder === 'launcher') {
      // A desktop launch's address is its own dashboard's, unknown to a second one.
      say(desktopToken ? 'Renaski is already running.' : `Renaski is already running → ${dashboardUrl()}`);
      say('Stop it with npm run stop, or Ctrl+C in its terminal.');
      // The Windows app shows this rather than closing without a word; it learns it before the exit.
      if (tellWindowsApp({ type: 'already-running' }, () => process.exit(0))) return new Promise<never>(() => undefined);
      process.exit(0);
    }
    // Alive, and nothing could say what it is: taking the lock could put a second launcher on one database.
    if (holder === 'unsure') {
      fail(
        `Could not tell whether process ${pid}, named in ${paths.lock}, is Renaski: the system did not answer in time. ` +
          'Try again in a moment. If Renaski is not running, delete that file and start again.',
      );
    }
    fs.rmSync(paths.lock, { force: true });
  }
  fail(`Could not take ${paths.lock}. Is another Renaski starting right now?`);
}

function releaseLock(paths: Paths): void {
  fs.rmSync(paths.lock, { force: true });
  fs.rmSync(paths.stopRequest, { force: true });
}

function stopChild(child: Child): Promise<void> {
  const proc = child.process;
  if (!proc) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => proc.kill('SIGKILL'), CHILD_STOP_GRACE_MS);
    proc.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    const shutdown: LauncherMessage = { type: 'shutdown' };
    if (proc.connected) proc.send(shutdown);
    else proc.kill('SIGTERM');
  });
}

async function stopRunning(paths: Paths): Promise<void> {
  const lockText = readText(paths.lock);
  const pid = firstLinePid(lockText);
  const holder = pid === null ? 'nobody' : lockHolder(await commandLineOf(pid), pidAlive(pid), lockScript(lockText));
  if (holder === 'nobody') {
    say('Renaski is not running.');
    return;
  }
  // The request is a file only a launcher reads, so it is safe to leave for a process nothing could name.
  fs.writeFileSync(paths.stopRequest, '');
  say(
    holder === 'unsure'
      ? `The system did not say in time what process ${pid} is; asking it to stop as Renaski, and waiting…`
      : 'Asked Renaski to stop; waiting…',
  );
  const deadline = Date.now() + STOP_COMMAND_WAIT_MS;
  while (Date.now() < deadline) {
    if (!fs.existsSync(paths.lock)) {
      say('Stopped.');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
  }
  fail(`Renaski did not stop within ${STOP_COMMAND_WAIT_MS / 1000} seconds. Look at the terminal it runs in.`);
}

function dashboardPort(): number {
  return Number(process.env.WEB_PORT?.trim()) || DEFAULT_WEB_PORT;
}

function dashboardUrl(): string {
  if (desktopToken) return `http://${DESKTOP_HOST}:${desktopPort ?? 0}`;
  const host = process.env.WEB_HOST?.trim();
  const shown = !host || host === '0.0.0.0' ? '127.0.0.1' : host;
  return `http://${shown}:${dashboardPort()}`;
}

function openBrowser(url: string): void {
  if (process.env.CI || process.env.APPLYPACK_NO_OPEN) return;
  const [command, args]: [string, string[]] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['explorer.exe', [url]]
    : ['xdg-open', [url]];
  const opener = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
  opener.on('error', () => undefined);
  opener.unref();
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

main().catch((err: unknown) => {
  fail(`Renaski could not start: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
