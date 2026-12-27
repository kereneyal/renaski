// `npm run test:disposable -- run -- <command…>` and friends (ADR 1077).
//
// The only way a test, the route smoke or a drill gets a database to write to:
//
//   run [--migrate] -- <command…>
//                       start a PostgreSQL cluster of its own in a new
//                       temporary folder, create one database in it, mark it,
//                       and run the command with an isolated profile: its own
//                       data folder, the memory secret store, no AI key,
//                       DATABASE_URL and the run's token. --migrate applies the
//                       migrations first (scripts/prisma.cjs, as `npm run
//                       prisma:migrate:deploy`). Everything is stopped and
//                       deleted afterwards.
//   test-suites         discover all *.db.test.ts files and run each in its
//                       own newly migrated cluster and isolated profile.
//   create              on the server DISPOSABLE_SERVER_URL reaches (CI's
//                       service container), create a new database and mark it.
//   adopt               mark the database DATABASE_URL names, only if it is
//                       empty (a fresh service database).
//   drop                drop the database DATABASE_URL names, only if it
//                       carries this run's marker.
//   serve --port N --dir D --user U --database DB
//                       CI's throwaway server in place of a service container:
//                       the bundled PostgreSQL in a new folder D under the
//                       system's or the runner's temp folder, on loopback port N
//                       (never an install's), with one empty database DB that
//                       `adopt` then marks. Left running for the job.
//   stop --dir D        stop the server `serve` started in D.
//
// create and adopt print KEY=value lines for $GITHUB_ENV (or `export` lines
// with --shell). URLs are read from the environment, never from the command
// line. Each step refuses a server that is an install's: its port, its data
// directory or its system identifier (src/isolation/identity.ts).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { adoptDisposable, createDisposable, createEmptyDatabase, dropDisposable, newDisposableToken } from '../isolation/admin';
import { DISPOSABLE_TOKEN_ENV } from '../isolation/identity';
import { discoverDatabaseSuites, runDatabaseSuites } from '../isolation/db-suites';
import { PREFERRED_PORT } from '../local/db-state';
import { binaries, CONF_LINES, initdbArgs, pgCtlStartArgs, pgCtlStopArgs, platformPackage } from '../local/postgres-setup';

const USER = 'disposable';

/**
 * initdb for a throwaway cluster: the install's own arguments
 * (`postgres-setup.ts:initdbArgs` — UTF-8, and the locale each system has:
 * C.UTF-8, or ICU on Windows, which has no locale of that name), with trust
 * instead of a password file, since nothing but this run reaches it.
 */
export function disposableInitdbArgs(pgdata: string, user: string, platform: NodeJS.Platform): string[] {
  const kept = initdbArgs(pgdata, user, '', platform).filter((arg) => !arg.startsWith('--auth=') && !arg.startsWith('--pwfile='));
  return [`--pgdata=${pgdata}`, '--auth=trust', ...kept.filter((arg) => !arg.startsWith('--pgdata='))];
}
const REPO = path.resolve(__dirname, '..', '..');
/** Variables a disposable run never passes on: credentials, AI keys, and anything that names another database. */
const DROPPED_ENV = /(^ANTHROPIC_|^OPENAI_|^GEMINI_|^GOOGLE_|^CLAUDE_|^TELEGRAM_|^DISCORD_|_API_KEY$|_TOKEN$|_SECRET$|PASSWORD|^DATABASE_URL$|^APPLYPACK_DATA_DIR$|^APPLYPACK_SECRET_STORE$|^RENASKI_(TEST|DRILL)_DATABASE$|^GMAIL_)/;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function packageRoot(): string {
  const pkg = platformPackage(process.platform, process.arch);
  if (!pkg) fail(`no bundled PostgreSQL for ${process.platform}-${process.arch}`);
  return path.resolve(path.dirname(require.resolve(pkg)), '..');
}

function target(url: string): string {
  const u = new URL(url);
  return `${u.hostname.toLowerCase()}:${u.port || '5432'}/${decodeURIComponent(u.pathname.replace(/^\//, ''))}`;
}

function envLines(url: string, token: string): Record<string, string> {
  return {
    DATABASE_URL: url,
    [DISPOSABLE_TOKEN_ENV]: token,
    RENASKI_TEST_DATABASE: target(url),
    RENASKI_DRILL_DATABASE: target(url),
    SMOKE_DISPOSABLE_DATABASE: '1',
  };
}

function print(lines: Record<string, string>, shell: boolean): void {
  for (const [k, v] of Object.entries(lines)) say(shell ? `export ${k}=${JSON.stringify(v)}` : `${k}=${v}`);
}

async function run(command: string[], migrate: boolean): Promise<number> {
  if (command.length === 0) fail('usage: disposable-db run [--migrate] -- <command…>');
  const root = mkdtempSync(path.join(os.tmpdir(), 'renaski-disposable-'));
  const pgdata = path.join(root, 'pgdata');
  const dataDir = path.join(root, 'data');
  mkdirSync(dataDir);
  const { initdb, pgCtl } = binaries(packageRoot(), process.platform);
  let started = false;
  try {
    execFileSync(initdb, disposableInitdbArgs(pgdata, USER, process.platform), { stdio: 'ignore' });
    appendFileSync(path.join(pgdata, 'postgresql.conf'), CONF_LINES);
    const port = await freePort();
    execFileSync(pgCtl, pgCtlStartArgs(pgdata, path.join(root, 'postgres.log'), port), { stdio: 'ignore' });
    started = true;
    const token = newDisposableToken();
    const { url } = await createDisposable(`postgresql://${USER}@127.0.0.1:${port}/postgres`, token);
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!DROPPED_ENV.test(k)) env[k] = v;
    Object.assign(env, envLines(url, token), {
      APPLYPACK_DATA_DIR: dataDir,
      APPLYPACK_SECRET_STORE: 'memory',
      APPLYPACK_ISOLATED_RUN: root,
      APPLYPACK_NO_OPEN: '1',
    });
    process.stderr.write(`disposable database ${target(url)} in ${root}\n`);
    if (migrate) {
      const m = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'prisma.cjs'), 'migrate', 'deploy'], { stdio: ['ignore', 'ignore', 'inherit'], env, cwd: REPO });
      if (m.status !== 0) {
        process.stderr.write('the migrations did not apply to the disposable database\n');
        return m.status ?? 1;
      }
    }
    const child = spawn(command[0]!, command.slice(1), { stdio: 'inherit', env });
    return await new Promise<number>((resolve) => child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0))));
  } finally {
    if (started) {
      try {
        execFileSync(pgCtl, pgCtlStopArgs(pgdata), { stdio: 'ignore' });
      } catch {
        // the folder goes either way; a cluster that will not stop is named
        process.stderr.write(`the disposable cluster in ${root} did not stop; stop it with pg_ctl -D ${pgdata} stop\n`);
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}

/** A folder `serve` may use: absolute, under the system's or the runner's temp folder, never `.`/`..` tricks. */
function servedDir(dir: string | undefined): string {
  if (!dir || !path.isAbsolute(dir)) fail('serve and stop need --dir, an absolute path');
  const roots = [os.tmpdir(), process.env.RUNNER_TEMP].filter((r): r is string => !!r && existsSync(r)).map((r) => realpathSync(r));
  const parent = path.dirname(path.resolve(dir));
  const real = existsSync(parent) ? realpathSync(parent) : '';
  const inside = roots.some((root) => real === root || real.startsWith(`${root}${path.sep}`));
  if (!inside) fail(`refused: ${dir} is not inside the system's or the runner's temp folder`);
  return path.join(real, path.basename(dir));
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

/** CI's throwaway server: the bundled PostgreSQL, started where no install is, with one empty database. */
async function serve(args: string[]): Promise<void> {
  const port = Number(flag(args, '--port'));
  const user = flag(args, '--user') ?? '';
  const database = flag(args, '--database') ?? '';
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('serve needs --port, a port from 1024 to 65535');
  if (port === PREFERRED_PORT) fail(`refused: port ${PREFERRED_PORT} is where an install's built-in database answers`);
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(user)) fail('serve needs --user, a plain role name');
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(database)) fail('serve needs --database, a plain database name');
  const root = servedDir(flag(args, '--dir'));
  if (existsSync(root)) fail(`refused: ${root} already exists; serve makes a new folder`);
  mkdirSync(root);
  const pgdata = path.join(root, 'pgdata');
  const { initdb, pgCtl } = binaries(packageRoot(), process.platform);
  execFileSync(initdb, disposableInitdbArgs(pgdata, user, process.platform), { stdio: 'ignore' });
  // Loopback only, by name: the job's URLs say localhost, which may resolve to ::1 before 127.0.0.1.
  appendFileSync(path.join(pgdata, 'postgresql.conf'), `${CONF_LINES}listen_addresses = 'localhost'\n`);
  execFileSync(pgCtl, pgCtlStartArgs(pgdata, path.join(root, 'postgres.log'), port), { stdio: 'ignore' });
  await createEmptyDatabase(`postgresql://${user}@127.0.0.1:${port}/postgres`, database);
  process.stderr.write(`throwaway server: the bundled PostgreSQL on localhost:${port}, database ${database}, in ${root}\n`);
}

function stop(args: string[]): void {
  const pgdata = path.join(servedDir(flag(args, '--dir')), 'pgdata');
  if (!existsSync(pgdata)) fail(`no server was started in ${pgdata}`);
  const { pgCtl } = binaries(packageRoot(), process.platform);
  execFileSync(pgCtl, pgCtlStopArgs(pgdata), { stdio: 'ignore' });
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const shell = rest.includes('--shell');
  switch (cmd) {
    case 'run': {
      const at = rest.indexOf('--');
      const flags = at >= 0 ? rest.slice(0, at) : [];
      process.exitCode = await run(at >= 0 ? rest.slice(at + 1) : rest, flags.includes('--migrate'));
      return;
    }
    case 'test-suites': {
      if (rest.length !== 0) fail('usage: disposable-db test-suites');
      const suites = discoverDatabaseSuites(path.join(REPO, 'src'));
      process.exitCode = await runDatabaseSuites(suites, async (suite) => {
        process.stderr.write(`database suite: ${path.relative(REPO, suite)}\n`);
        return run([process.execPath, '--import', 'tsx', '--import', './src/test-isolation-bootstrap.mjs', '--test', suite], true);
      });
      return;
    }
    case 'create': {
      const server = process.env.DISPOSABLE_SERVER_URL?.trim();
      if (!server) fail('set DISPOSABLE_SERVER_URL to a maintenance database of the throwaway server');
      const token = process.env[DISPOSABLE_TOKEN_ENV]?.trim() || newDisposableToken();
      const { url } = await createDisposable(server, token);
      print(envLines(url, token), shell);
      return;
    }
    case 'adopt': {
      const url = process.env.DATABASE_URL?.trim();
      if (!url) fail('set DATABASE_URL to the empty database to adopt');
      const token = process.env[DISPOSABLE_TOKEN_ENV]?.trim() || newDisposableToken();
      await adoptDisposable(url, token);
      print(envLines(url, token), shell);
      return;
    }
    case 'drop': {
      const url = process.env.DATABASE_URL?.trim();
      const token = process.env[DISPOSABLE_TOKEN_ENV]?.trim();
      if (!url || !token) fail(`set DATABASE_URL and ${DISPOSABLE_TOKEN_ENV}`);
      await dropDisposable(url, token);
      return;
    }
    case 'serve':
      await serve(rest);
      return;
    case 'stop':
      stop(rest);
      return;
    default:
      fail('usage: disposable-db run [--migrate] -- <command…> | test-suites | create | adopt | drop [--shell] | serve --port N --dir D --user U --database DB | stop --dir D');
  }
}

if (require.main === module) main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
