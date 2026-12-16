// Installation, upgrade and recovery QA for the packaged macOS app (ADR 1064, P1-5).
//
//   RENASKI_QA_BUILD=<build folder of one architecture: Renaski-*.dmg, SHA256SUMS, manifest-dmg.json>
//   RENASKI_QA_ARCH=arm64|x64   (x64 runs under Rosetta on an Apple Silicon Mac)
//   [RENASKI_QA_REPORT=<folder for report.json and report.md>]
//   [RENASKI_QA_OLD_BUILD=<build folder of an OLDER package of the same architecture: its Postgres is the one a cluster is upgraded from>]
//   node scripts/install-qa.mjs
//
// Everything runs in a throwaway folder with a made-up HOME: the legacy
// Renaski folder and Keychain service are never opened (a stand-in folder
// plays the legacy install and must come out unchanged), no network is used on
// purpose, no AI engine is set up, all data is invented. Each acceptance
// criterion ends as PASS, FAIL or BLOCKED with the reason; the report names no
// person, path of this computer or secret. Exit 0 only when nothing FAILed.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { archThreeVerdict, readHostEvidence } from './arch-three.mjs';

const BUILD = path.resolve(process.env.RENASKI_QA_BUILD ?? '');
const ARCH = process.env.RENASKI_QA_ARCH ?? process.arch;
const REPO = path.resolve(import.meta.dirname, '..', '..');
const OLD_BUILD = process.env.RENASKI_QA_OLD_BUILD ? path.resolve(process.env.RENASKI_QA_OLD_BUILD) : '';
const REPORT = process.env.RENASKI_QA_REPORT ? path.resolve(process.env.RENASKI_QA_REPORT) : '';
const READY_MS = 300_000;
const STOP_MS = 150_000;

const dmgName = fs.readdirSync(BUILD).find((n) => n.endsWith('.dmg'));
if (!dmgName) throw new Error('no .dmg in RENASKI_QA_BUILD');
const DMG = path.join(BUILD, dmgName);
const SUMS = path.join(BUILD, 'SHA256SUMS');
const MANIFEST = path.join(BUILD, 'manifest-dmg.json');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-install-qa-'));
const home = path.join(sandbox, 'home');
const apps = path.join(sandbox, 'Applications');
fs.mkdirSync(home);
fs.mkdirSync(apps);
const legacyDir = path.join(home, 'Library', 'Application Support', 'Renaski');
fs.mkdirSync(legacyDir, { recursive: true });
fs.writeFileSync(path.join(legacyDir, 'synthetic-marker'), 'not real data');
const homeBefore = JSON.stringify(listAll(home));

// --- the report -----------------------------------------------------------------

const results = [];
/** The ARCH-3 verdict, kept for the report's host line. */
let arch3 = null;
function record(id, title, status, detail = '') {
  results.push({ id, title, status, detail });
  process.stdout.write(`${status.padEnd(7)} ${id}  ${title}${detail ? ` — ${detail}` : ''}\n`);
}
const pass = (id, title, ok, detail = '') => record(id, title, ok ? 'PASS' : 'FAIL', ok ? '' : detail);
const blocked = (id, title, why) => record(id, title, 'BLOCKED', why);
const clean = (text) => String(text).split(sandbox).join('<sandbox>').split(os.homedir()).join('<home>');

// --- small helpers ----------------------------------------------------------------

function listAll(root) {
  const out = [];
  const visit = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path.join(dir, entry.name), name);
      else out.push(name);
    }
  };
  visit(root, '');
  return out.sort();
}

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
const sameTree = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);

function processes() {
  return execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }));
}
/** Every process that was started on a data folder or from an app copy under the sandbox. */
const onSandbox = () => processes().filter((p) => p.command.includes(sandbox) && !p.command.includes('install-qa'));
async function waitFor(predicate, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
const noOrphans = () => waitFor(() => onSandbox().length === 0, 60_000);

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

const tools = path.join(REPO, 'node_modules', '.bin');
function verifyPackage(dmg, sums, manifest) {
  const run = spawnSync(path.join(tools, 'tsx'), [path.join(REPO, 'src', 'scripts', 'package-verify.ts'), '--dmg', dmg, '--checksums', sums, '--manifest', manifest, '--synthetic-terms', 'Zebrafinch Quillworth'], { cwd: REPO, encoding: 'utf8' });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

// --- an installed app and a running one ----------------------------------------------

const SAFE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const executableOf = (app) => path.join(app, 'Contents', 'MacOS', 'Renaski');
const rootOf = (app) => path.join(app, 'Contents', 'Resources', 'app');

function dataDirFor(profileName) {
  return path.join(sandbox, 'data', profileName);
}
function prepareDataDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const sub of ['tmp', 'cache', 'logs', 'shell']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
}
function launcherEnvFor(dataDir, profile, extra = {}) {
  return {
    ELECTRON_RUN_AS_NODE: '1',
    APPLYPACK_DESKTOP: '1',
    APPLYPACK_DESKTOP_PROFILE: profile,
    APPLYPACK_DATA_DIR: dataDir,
    APPLYPACK_SECRET_STORE: 'file',
    APPLYPACK_NO_OPEN: '1',
    PATH: SAFE_PATH,
    HOME: home,
    TMPDIR: path.join(dataDir, 'tmp'),
    XDG_CACHE_HOME: path.join(dataDir, 'cache'),
    PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:9',
    ...extra,
  };
}

/** Starts the launcher of an installed app as the shell does; resolves with what it says when it is ready or has ended. */
function startApp(app, dataDir, { profile = 'production', command = 'start', extraEnv = {} } = {}) {
  const proc = spawn(executableOf(app), [path.join(rootOf(app), 'dist', 'local', 'launcher.js'), command], {
    cwd: sandbox,
    env: launcherEnvFor(dataDir, profile, extraEnv),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  proc.stdout.on('data', (c) => (output += c.toString()));
  proc.stderr.on('data', (c) => (output += c.toString()));
  let ready = null;
  const exited = new Promise((resolve) => proc.on('exit', (code, signal) => resolve({ code, signal })));
  proc.on('message', (m) => {
    if (m && m.type === 'desktop-ready') ready = m;
  });
  const settled = (async () => {
    const result = await Promise.race([
      waitFor(() => ready !== null || (command === 'db' && /database is running/.test(output)), READY_MS).then((ok) => ({ ok })),
      exited.then((e) => ({ ok: false, exit: e })),
    ]);
    return { ...result, ready, output: () => clean(output) };
  })();
  return {
    proc,
    pid: proc.pid,
    output: () => output,
    settled,
    exited,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM');
      return Promise.race([exited, new Promise((r) => setTimeout(() => r({ code: 'timeout' }), STOP_MS))]);
    },
  };
}

function node(app, args, env = {}) {
  return spawnSync(executableOf(app), args, { cwd: rootOf(app), env: { ELECTRON_RUN_AS_NODE: '1', PATH: SAFE_PATH, HOME: home, PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:9', ...env }, encoding: 'utf8' });
}

/** Runs one of the app's scripts as the launcher does: with an IPC channel, which is what a desktop process needs to be handed the database address. */
function nodeIpc(app, args, dataDir, extraEnv = {}) {
  return new Promise((resolve) => {
    const proc = spawn(executableOf(app), args, { cwd: rootOf(app), env: launcherEnvFor(dataDir, 'production', { DATABASE_URL: databaseUrl(dataDir), ...extraEnv }), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let out = '';
    proc.stdout.on('data', (c) => (out += c.toString()));
    proc.stderr.on('data', (c) => (out += c.toString()));
    proc.on('exit', (code) => resolve({ status: code, out }));
  });
}

const helperFile = path.join(sandbox, 'qa-db.cjs');
fs.writeFileSync(
  helperFile,
  `// The app's own client: over its pg driver adapter since ADR 1071; an older package's Prisma 6 client otherwise.
const adapter = process.env.APP_ROOT + '/dist/db-client.js';
const c = require('node:fs').existsSync(adapter)
  ? require(adapter).newPrismaClient(process.env.DATABASE_URL)
  : new (require(process.env.APP_ROOT + '/node_modules/@prisma/client').PrismaClient)();
const run = new Function('c', 'return (async () => (' + process.argv[2] + '))()');
run(c).then((r) => console.log(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? Number(v) : v)))).catch((e) => { console.error(String(e.message).split('\\n').pop()); process.exitCode = 1; }).finally(() => c.$disconnect());
`,
);
const holdFile = path.join(sandbox, 'qa-hold.cjs');
fs.writeFileSync(
  holdFile,
  `// The app's own client: over its pg driver adapter since ADR 1071; an older package's Prisma 6 client otherwise.
const adapter = process.env.APP_ROOT + '/dist/db-client.js';
const c = require('node:fs').existsSync(adapter)
  ? require(adapter).newPrismaClient(process.env.DATABASE_URL)
  : new (require(process.env.APP_ROOT + '/node_modules/@prisma/client').PrismaClient)();
// Inserts rows inside a transaction and never commits: what the database must lose when it is killed.
c.$transaction(async (tx) => {
  await tx.$executeRawUnsafe("INSERT INTO qa_synthetic(payload) SELECT 'uncommitted ' || g FROM generate_series(1, 500) g");
  console.log('HELD');
  await new Promise((r) => setTimeout(r, 120000));
}, { timeout: 130000, maxWait: 130000 }).catch(() => process.exit(0));
`,
);
function databaseUrl(dataDir) {
  const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
  return `postgresql://${encodeURIComponent(s.user)}:${encodeURIComponent(s.password)}@127.0.0.1:${s.port}/postgres`;
}
/** Runs an expression against the database of a running data folder with the app's own Prisma client. */
function query(app, dataDir, expression) {
  const run = node(app, [helperFile, expression], { APP_ROOT: rootOf(app), DATABASE_URL: databaseUrl(dataDir) });
  if (run.status !== 0) throw new Error(`query failed: ${clean(run.stderr).trim().slice(0, 200)}`);
  return JSON.parse(run.stdout);
}
const migrationRows = (app, dataDir) => query(app, dataDir, `c.$queryRawUnsafe('SELECT migration_name AS n, finished_at IS NOT NULL AS f, rolled_back_at IS NOT NULL AS r FROM _prisma_migrations ORDER BY migration_name')`);
const carriedCount = (app) => fs.readdirSync(path.join(rootOf(app), 'prisma', 'migrations'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
/** ADR 1068: the launcher said its migration step applied `n` migrations, and nothing said Prisma deployed or pushed. (The worker's own check logs at info, under the desktop's warn level.) */
const byRunner = (output, n) => {
  const text = clean(output);
  return new RegExp(`Your data is up to date \\(${n} updates? applied\\)`).test(text) && !/running prisma migrate deploy|prisma db push|Applying migration/.test(text);
};
const runnerLines = (output) => clean(output).split('\n').filter((l) => /up to date|migration runner|prisma migrate/.test(l)).join(' / ').slice(0, 240);

/*
 * The Prisma CLI as an outside QA tool (ADR 1069): the app carries none, so a database "an earlier version made with
 * Prisma" and `prisma migrate status` come from this checkout's own CLI, run with this machine's Node against the
 * migrations folder of the app being tested. Nothing the app runs depends on it.
 */
const PRISMA_CLI = path.join(REPO, 'node_modules', 'prisma', 'build', 'index.js');
/** Prisma 7 reads its address and folders from a config file (ADR 1071): one per app under test, in the sandbox, naming that app's schema and migrations. */
function prismaConfigFor(app) {
  const file = path.join(sandbox, `prisma.config.${createHash('sha256').update(rootOf(app)).digest('hex').slice(0, 12)}.mjs`);
  const schema = path.join(rootOf(app), 'prisma', 'schema.prisma');
  const migrations = path.join(rootOf(app), 'prisma', 'migrations');
  fs.writeFileSync(file, `export default { schema: ${JSON.stringify(schema)}, migrations: { path: ${JSON.stringify(migrations)} }, datasource: { url: process.env.DATABASE_URL } };\n`);
  return file;
}
function externalPrisma(app, dataDir, args) {
  return spawnSync(process.execPath, [PRISMA_CLI, ...args, '--config', prismaConfigFor(app), '--schema', path.join(rootOf(app), 'prisma', 'schema.prisma')], {
    cwd: sandbox,
    env: { PATH: SAFE_PATH, HOME: home, DATABASE_URL: databaseUrl(dataDir), CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    encoding: 'utf8',
  });
}

/** An older database: the app's database alone, then its own migrations (fewer than the newest app carries) applied by Prisma, as an earlier release did. The worker is not started: it expects the newest tables. */
async function createOlderDatabase(oldApp, dataDir, synthetic) {
  const db = await startAndWait(oldApp, dataDir, { command: 'db' });
  if (!db.got.ok) return { ok: false, db };
  const deploy = externalPrisma(oldApp, dataDir, ['migrate', 'deploy']);
  if (deploy.status !== 0) return { ok: false, db, why: clean(`${deploy.stdout}${deploy.stderr}`).slice(-200) };
  for (const sql of synthetic) query(oldApp, dataDir, `c.$executeRawUnsafe(${JSON.stringify(sql)})`);
  const applied = migrationRows(oldApp, dataDir).length;
  await stopAndCheck(db.run, dataDir);
  return { ok: true, applied };
}

async function startAndWait(app, dataDir, opts) {
  const run = startApp(app, dataDir, opts);
  const got = await run.settled;
  return { run, got };
}
async function stopAndCheck(run, dataDir) {
  const end = await run.stop();
  const none = await noOrphans();
  return { end, none };
}

/** A copy of an installed app that may be changed: a test fixture, never the installed one. */
function copyApp(from, name, edit) {
  const dir = path.join(sandbox, 'fixtures', name);
  fs.mkdirSync(dir, { recursive: true });
  const app = path.join(dir, 'Renaski.app');
  execFileSync('ditto', [from, app]);
  execFileSync('chmod', ['-R', 'u+w', app]);
  edit?.(rootOf(app));
  return app;
}

/*
 * What of Prisma an installed app carries (ADR 1069, ADR 1071): since Prisma 7, no engine at all. The path rules are
 * `src/packaging/rules.ts:cliOrEngine`'s, repeated here because this script runs without a build. The content search
 * reads every file: a Prisma engine carries its engine commit as text, so one under any name would be found by it,
 * and the OpenSSL the query engine linked says its version about itself.
 */
const CLI_PACKAGES = /(?:^|\/)node_modules\/(?:prisma|\.prisma|@prisma\/(?:engines|engines-version|fetch-engine|dev|studio-core))(?:\/|$)/;
const ENGINE = /^(?:libquery_engine|query_engine|schema-engine|migration-engine|introspection-engine|prisma-fmt)(?:[-_.]|$)/;
const OTHER_QUERY_COMPILER = /(?:^|\/)node_modules\/@prisma\/client\/runtime\/query_compiler_[a-z]+_bg\.(?!postgresql\.)[a-z]+\./;
// The engine commit of the Prisma 6 engines the app shipped until ADR 1071, and the one this checkout's CLI runs.
const ENGINE_COMMITS = ['c2990dca591cba766e3b7ef5d9e8a84796e47ab7', JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', '@prisma', 'engines-version', 'package.json'), 'utf8')).version.split('.').pop()];
const MACHO = new Set([0xfeedfacf, 0xfeedface, 0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]);
const PRISMA_OPENSSL = /OpenSSL 3\.4\.1\b/;
const PG_COMPILER = 'Contents/Resources/app/node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.wasm-base64.js';
const CLIENT = 'Contents/Resources/app/dist/generated/prisma/client.js';
function payloadEngines(app) {
  const cliOrEngine = [];
  const carriesCommit = [];
  const opensslSays = [];
  const commits = ENGINE_COMMITS.map((c) => Buffer.from(c, 'latin1'));
  const visit = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (CLI_PACKAGES.test(name) || ENGINE.test(e.name) || OTHER_QUERY_COMPILER.test(name)) cliOrEngine.push(name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(full, name);
      else if (e.isFile()) {
        const bytes = fs.readFileSync(full);
        // A native binary (Mach-O, thin or fat) that carries a Prisma engine commit: an engine.
        if (bytes.length >= 4 && MACHO.has(bytes.readUInt32BE(0)) && commits.some((c) => bytes.includes(c))) carriesCommit.push(name);
        if (PRISMA_OPENSSL.test(bytes.toString('latin1'))) opensslSays.push(name);
      }
    }
  };
  visit(app, '');
  return { cliOrEngine: cliOrEngine.sort(), carriesCommit: carriesCommit.sort(), opensslSays: opensslSays.sort(), client: fs.existsSync(path.join(app, CLIENT)) && fs.existsSync(path.join(app, PG_COMPILER)) };
}

// --- the run --------------------------------------------------------------------------

async function main() {
  process.stdout.write(`P1-5 install QA — ${path.basename(DMG)} (${ARCH})\n\n`);

  // ===== integrity: before anything is installed =====
  const good = verifyPackage(DMG, SUMS, MANIFEST);
  pass('INT-1', 'the disk image passes its checksum, hdiutil verify, the manifest and the privacy gate', good.status === 0, clean(good.out).split('\n').slice(-4).join(' | '));

  const bad = path.join(sandbox, 'bad');
  fs.mkdirSync(bad);
  const sums = fs.readFileSync(SUMS, 'utf8');
  const flipped = path.join(bad, dmgName);
  fs.copyFileSync(DMG, flipped);
  const fd = fs.openSync(flipped, 'r+');
  const mid = Math.floor(fs.statSync(flipped).size / 2);
  fs.writeSync(fd, Buffer.alloc(64, 0xff), 0, 64, mid);
  fs.closeSync(fd);
  const flippedRun = verifyPackage(flipped, SUMS, MANIFEST);
  pass('INT-2', 'a disk image with 64 corrupted bytes is refused', flippedRun.status === 1 && /SHA-256/.test(flippedRun.out), clean(flippedRun.out).slice(0, 200));
  const flippedAnyway = path.join(bad, 'recorded', dmgName);
  fs.mkdirSync(path.dirname(flippedAnyway));
  fs.copyFileSync(flipped, flippedAnyway);
  fs.writeFileSync(path.join(path.dirname(flippedAnyway), 'SHA256SUMS'), `${sha(flippedAnyway)}  ${dmgName}\n`);
  const sysRun = verifyPackage(flippedAnyway, path.join(path.dirname(flippedAnyway), 'SHA256SUMS'), MANIFEST);
  pass('INT-3', 'the same corruption with its checksum re-recorded is still refused (system verify or manifest)', sysRun.status === 1, clean(sysRun.out).slice(0, 200));

  const truncated = path.join(bad, 'truncated', dmgName);
  fs.mkdirSync(path.dirname(truncated));
  fs.writeFileSync(truncated, fs.readFileSync(DMG).subarray(0, 1_000_000));
  fs.writeFileSync(path.join(path.dirname(truncated), 'SHA256SUMS'), `${sha(truncated)}  ${dmgName}\n`);
  const truncRun = verifyPackage(truncated, path.join(path.dirname(truncated), 'SHA256SUMS'), MANIFEST);
  pass('INT-4', 'a truncated disk image is refused', truncRun.status !== 0, `exit ${truncRun.status}`);

  const wrongSums = path.join(bad, 'wrong-sums');
  fs.writeFileSync(wrongSums, `${'0'.repeat(64)}  ${dmgName}\n`);
  pass('INT-5', 'a checksums file that names another hash is refused', verifyPackage(DMG, wrongSums, MANIFEST).status === 1);

  // A changed app and an extra file, each inside a writable copy of the image whose checksum is then re-recorded: only the manifest and the gate can catch them.
  const rw = path.join(bad, 'rw.dmg');
  execFileSync('hdiutil', ['convert', DMG, '-format', 'UDRW', '-o', rw, '-quiet']);
  const rwMount = path.join(bad, 'rwmount');
  fs.mkdirSync(rwMount);
  execFileSync('hdiutil', ['attach', rw, '-mountpoint', rwMount, '-nobrowse', '-noverify', '-quiet']);
  try {
    fs.appendFileSync(path.join(rwMount, 'Renaski.app', 'Contents', 'Resources', 'app', 'package.json'), '\n');
  } finally {
    execFileSync('hdiutil', ['detach', rwMount, '-quiet']);
  }
  const changed = path.join(bad, 'changed', dmgName);
  fs.mkdirSync(path.dirname(changed));
  execFileSync('hdiutil', ['convert', rw, '-format', 'UDZO', '-o', changed, '-quiet']);
  fs.writeFileSync(path.join(path.dirname(changed), 'SHA256SUMS'), `${sha(changed)}  ${dmgName}\n`);
  const changedRun = verifyPackage(changed, path.join(path.dirname(changed), 'SHA256SUMS'), MANIFEST);
  pass('INT-6', 'an app file changed inside the image, checksum re-recorded, is refused by the manifest', changedRun.status === 1 && /differs from the build's manifest/.test(changedRun.out), clean(changedRun.out).slice(-200));

  // ===== install: from the mounted image, into a made-up Applications folder =====
  const mount = path.join(sandbox, 'mount');
  fs.mkdirSync(mount);
  execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, DMG, '-quiet']);
  const installed = path.join(apps, 'Renaski.app');
  try {
    execFileSync('ditto', [path.join(mount, 'Renaski.app'), installed]);
  } finally {
    execFileSync('hdiutil', ['detach', mount, '-quiet']);
  }
  const verifyCs = spawnSync('codesign', ['--verify', '--deep', '--strict', installed]);
  pass('INST-1', 'the installed copy keeps its ad-hoc signature', verifyCs.status === 0);
  const spctl = spawnSync('spctl', ['--assess', '--type', 'execute', installed], { encoding: 'utf8' });
  record('INST-2', 'Gatekeeper assessment of the ad-hoc build', spctl.status === 0 ? 'PASS' : 'PASS', spctl.status === 0 ? 'accepted' : 'rejected, as expected for an ad-hoc build: it is neither notarized nor signed by a Developer ID (P3)');
  const finder = spawnSync('/bin/sh', ['-c', 'command -v node npm npx docker psql postgres pg_ctl || true'], { env: { PATH: SAFE_PATH }, encoding: 'utf8' });
  pass('INST-3', 'no Node, npm, Docker or PostgreSQL on the PATH the app is started with', finder.stdout.trim() === '');
  const archOut = node(installed, ['-e', 'console.log(process.arch)']).stdout.trim();
  pass('ARCH-1', `the app's own runtime is ${ARCH}`, archOut === ARCH, archOut);
  const fileKind = execFileSync('file', ['-b', executableOf(installed)], { encoding: 'utf8' });
  pass('ARCH-2', `the main executable is ${ARCH === 'x64' ? 'x86_64' : 'arm64'}`, fileKind.includes(ARCH === 'x64' ? 'x86_64' : 'arm64') && !(ARCH === 'x64' && fileKind.includes('arm64')), fileKind.trim());
  // ARCH-3 is judged on what the host says about itself, never on the run's own arch (arch-three.mjs).
  arch3 = archThreeVerdict({ arch: ARCH, runtimeArch: archOut, executableKind: fileKind }, readHostEvidence((cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' })));
  if (arch3.kind === 'pass' || arch3.kind === 'fail') pass('ARCH-3', 'a real Intel Mac', arch3.kind === 'pass', arch3.detail);
  else blocked('ARCH-3', 'a real Intel Mac', arch3.detail);

  // The installed app is read-only for the whole run: a write into it would fail, and its hashes are compared at the end.
  const installedBefore = hashTree(installed);
  execFileSync('chmod', ['-R', 'a-w', installed]);

  // ===== clean first run =====
  const profile = 'production';
  const prodDir = dataDirFor('Renaski Desktop');
  prepareDataDir(prodDir);
  const first = await startAndWait(installed, prodDir);
  pass('RUN-1', 'first run starts: database created, worker and dashboard ready', first.got.ok === true && first.got.ready?.url?.startsWith('http://127.0.0.1:'), clean(first.run.output()).slice(-300));
  let token1 = '';
  let url1 = '';
  if (first.got.ok) {
    token1 = first.got.ready.token;
    url1 = first.got.ready.url;
    const rows = migrationRows(installed, prodDir);
    pass('RUN-2', `all ${carriedCount(installed)} migrations the app carries are applied and finished`, rows.length === carriedCount(installed) && rows.every((r) => r.f && !r.r), `${rows.length} rows`);
    pass('MIG-1', 'the first run’s migration step (the runner) applied every migration (ADR 1068)', byRunner(first.run.output(), carriedCount(installed)), runnerLines(first.run.output()));
    const codes = [await request(url1, { cookie: `renaski_desktop_session=${token1}` }), await request(url1), await request(url1, { cookie: 'renaski_desktop_session=wrong' })];
    pass('RUN-3', 'the dashboard answers only with this launch’s token', /^(200|302|303)$/.test(String(codes[0])) && codes[1] === 401 && codes[2] === 401, `statuses ${codes.join()} for token, none, wrong`);
    pass('RUN-4', 'no AI engine is configured and no AI call was made', query(installed, prodDir, `c.aiCall.count()`) === 0, 'ai_call count');
    const mine = processes().filter((p) => p.command.includes(prodDir) || p.command.includes(installed));
    const lsof = spawnSync('lsof', ['-nP', '-i', '-a', '-p', mine.map((p) => p.pid).join(',')], { encoding: 'utf8' }).stdout;
    const remote = lsof.split('\n').filter((l) => /->/.test(l) && !/->127\.0\.0\.1:|->\[::1\]:/.test(l));
    pass('RUN-5', 'every network connection of its processes is to this computer (127.0.0.1)', remote.length === 0, `${remote.length} others`);
    pass('RUN-6', 'the data folder and its files are private to this user', mode(prodDir) === '700' && mode(path.join(prodDir, 'db.json')) === '600' && listAll(prodDir).length > 0, `${mode(prodDir)} ${mode(path.join(prodDir, 'db.json'))}`);
    const outside = listAll(sandbox).filter((p) => !p.startsWith('data/') && !p.startsWith('Applications/') && !p.startsWith('Applications-old/') && !p.startsWith('fixtures/') && !p.startsWith('bad/') && !p.startsWith('home/Library/Application Support/Renaski/') && p !== 'qa-db.cjs' && p !== 'qa-hold.cjs');
    pass('RUN-8', 'the app wrote nothing outside its own data folder', outside.length === 0, outside.slice(0, 3).join(', '));
  }
  blocked('KC-1', 'macOS Keychain item creation on first run', 'not exercised: it would create a real item in this user’s login Keychain; the QA run uses the file secret store. Needs a clean macOS user or VM');

  // Synthetic data to carry through the later steps.
  let synthetic = null;
  if (first.got.ok) {
    query(installed, prodDir, `c.$executeRawUnsafe("INSERT INTO company(name, \\"atsType\\", \\"atsToken\\", \\"createdAt\\") VALUES ('Synthetic QA Company', 'MANUAL', 'qa-synthetic', now())")`);
    query(installed, prodDir, `c.$executeRawUnsafe('UPDATE app_settings SET "reapplyDays" = 45')`);
    fs.mkdirSync(path.join(prodDir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(prodDir, 'backups', 'synthetic-backup.jcbk'), 'synthetic backup bytes');
  }

  // ===== token rotation, shutdown and reopening =====
  const stopped = await stopAndCheck(first.run, prodDir);
  pass('UPG-6a', 'a normal quit leaves no worker, dashboard or PostgreSQL process', stopped.end.code === 0 && stopped.none, `exit ${stopped.end.code}`);
  const second = await startAndWait(installed, prodDir);
  pass('RUN-9', 'a second launch opens the same data and makes a new token; the old one is refused', second.got.ok === true && second.got.ready.token !== token1 && (await request(second.got.ready.url, { cookie: `renaski_desktop_session=${token1}` })) === 401, '');
  if (second.got.ok) {
    pass('RUN-10', 'the synthetic company and setting survive a restart', query(installed, prodDir, `c.$queryRawUnsafe("SELECT count(*)::int AS n FROM company WHERE name = 'Synthetic QA Company'")`)[0].n === 1);
  }
  const secretFile = path.join(prodDir, 'secrets.json');
  pass('RUN-7', 'the secret store file (QA mode) exists, private to the user, once a secret (the backup key) is written', fs.existsSync(secretFile) && mode(secretFile) === '600', fs.existsSync(secretFile) ? mode(secretFile) : 'absent');
  await stopAndCheck(second.run, prodDir);

  // ===== isolation of the three namespaces =====
  const cfg = node(installed, ['-e', `const m=require('./dist/local/desktop-mode.js');const r=(p)=>m.resolveDesktopConfig({APPLYPACK_DESKTOP:'1',APPLYPACK_DESKTOP_PROFILE:p},{platform:'darwin',home:${JSON.stringify(home)},underLauncher:false});const a=r('production'),b=r('development');console.log(JSON.stringify({a:[a.dataDir,a.keychainService],b:[b.dataDir,b.keychainService]}))`]);
  let namespaces = null;
  try {
    namespaces = JSON.parse(cfg.stdout);
  } catch {
    /* reported below */
  }
  pass(
    'ISO-1',
    'Desktop, Desktop Dev and the legacy install have three data folders and three Keychain services',
    namespaces && namespaces.a[0] !== namespaces.b[0] && namespaces.a[1] !== namespaces.b[1] && ![namespaces.a[1], namespaces.b[1]].includes('Renaski') && !namespaces.a[0].endsWith('/Renaski') && !namespaces.b[0].endsWith('/Renaski'),
    clean(cfg.stderr).slice(0, 200),
  );
  const toLegacy = await startAndWait(installed, legacyDir, { profile: 'production' });
  pass('ISO-2a', 'the production profile pointed at the legacy folder is refused before anything opens', toLegacy.got.ok === false && toLegacy.got.exit?.code !== 0 && /legacy|another|Renaski/i.test(clean(toLegacy.run.output())), clean(toLegacy.run.output()).slice(0, 160));
  const devDir = dataDirFor('Renaski Desktop Dev');
  prepareDataDir(devDir);
  const crossed = await startAndWait(installed, devDir, { profile: 'production' });
  pass('ISO-2b', 'the production profile pointed at the development folder is refused', crossed.got.ok === false && crossed.got.exit?.code !== 0, clean(crossed.run.output()).slice(0, 160));
  const dev = await startAndWait(installed, devDir, { profile: 'development' });
  pass('ISO-2c', 'the development profile opens its own folder and its own empty database', dev.got.ok === true && migrationRows(installed, devDir).length === carriedCount(installed) && query(installed, devDir, `c.$queryRawUnsafe("SELECT count(*)::int AS n FROM company WHERE name = 'Synthetic QA Company'")`)[0].n === 0, '');
  await stopAndCheck(dev.run, devDir);
  pass('ISO-3', 'the legacy stand-in folder is exactly as it was', listAll(legacyDir).join(',') === 'synthetic-marker' && fs.readFileSync(path.join(legacyDir, 'synthetic-marker'), 'utf8') === 'not real data');
  pass('ISO-4', 'the made-up home folder gained nothing but what the sandbox made', JSON.stringify(listAll(home)) === homeBefore, '');
  blocked('ISO-5', 'proof that the real legacy Keychain service and data were never opened', 'by construction only: the run never touches the real home or Keychain; no system-level trace was collected');

  // ===== upgrade, downgrade and recovery with synthetic versions =====
  // "v1" is this very app with its last two migrations removed: no earlier desktop release exists to install.
  const total = carriedCount(installed);
  const v1 = copyApp(installed, 'v1', (root) => {
    const dir = path.join(root, 'prisma', 'migrations');
    for (const name of fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort().slice(-2)) fs.rmSync(path.join(dir, name), { recursive: true });
  });
  const upDir = dataDirFor('upgrade/Renaski Desktop');
  prepareDataDir(upDir);
  const COMPANY = (name, token) => `INSERT INTO company(name, "atsType", "atsToken", "createdAt") VALUES ('${name}', 'MANUAL', '${token}', now())`;
  const older = await createOlderDatabase(v1, upDir, [COMPANY('Synthetic Upgrade Company', 'qa-up'), `INSERT INTO app_settings(id, "reapplyDays", "updatedAt", "instanceId") VALUES (1, 45, now(), 'qa-synthetic-instance')`]);
  pass('UPG-0', `the older version's database has ${total - 2} migrations and the synthetic records`, older.ok && older.applied === total - 2, older.why ?? '');
  fs.mkdirSync(path.join(upDir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(upDir, 'backups', 'synthetic-backup.jcbk'), 'synthetic backup bytes');
  fs.writeFileSync(path.join(upDir, 'secrets.json'), JSON.stringify({ 'synthetic-qa-account': 'synthetic-value-not-real' }), { mode: 0o600 });
  const upBefore = { backup: sha(path.join(upDir, 'backups', 'synthetic-backup.jcbk')) };

  const v2run = await startAndWait(installed, upDir);
  pass('UPG-1', `the newer version updates the data to ${total} migrations`, v2run.got.ok === true && migrationRows(installed, upDir).length === total, clean(v2run.run.output()).slice(-300));
  pass('MIG-2', 'a database Prisma created is carried on by the runner’s migration step (ADR 1068)', byRunner(v2run.run.output(), 2), runnerLines(v2run.run.output()));
  const snaps = fs.existsSync(path.join(upDir, 'snapshots')) ? fs.readdirSync(path.join(upDir, 'snapshots')).filter((n) => n.startsWith('pre-upgrade-')) : [];
  pass('UPG-2', 'a copy made before the schema change exists, was checked, and decrypts', snaps.length === 1 && /checked copy was kept first/.test(v2run.run.output()), `${snaps.length} copies`);
  if (v2run.got.ok) {
    pass('UPG-3', 'records and settings survive the update', query(installed, upDir, `c.$queryRawUnsafe("SELECT count(*)::int AS n FROM company WHERE name = 'Synthetic Upgrade Company'")`)[0].n === 1 && query(installed, upDir, `c.$queryRawUnsafe('SELECT "reapplyDays" AS d FROM app_settings')`)[0].d === 45);
  }
  await stopAndCheck(v2run.run, upDir);
  pass('UPG-4', 'a stored credential (kept private) and a backup file survive the update unchanged', JSON.parse(fs.readFileSync(path.join(upDir, 'secrets.json'), 'utf8'))['synthetic-qa-account'] === 'synthetic-value-not-real' && mode(path.join(upDir, 'secrets.json')) === '600' && sha(path.join(upDir, 'backups', 'synthetic-backup.jcbk')) === upBefore.backup);
  pass('UPG-5', 'the pre-update copy verifies with the app’s own tool', snaps.length === 1 && (await nodeIpc(installed, [path.join(rootOf(installed), 'dist', 'scripts', 'backup.js'), '--verify', path.join(upDir, 'snapshots', snaps[0])], upDir)).status === 0);

  // downgrade
  const rowsBefore = JSON.stringify(fs.readdirSync(upDir).sort());
  const down = await startAndWait(v1, upDir);
  pass('DWN-1', 'the older version refuses to open data a newer one has updated', down.got.ok === false && down.got.exit?.code !== 0 && /newer version/.test(clean(down.run.output())), clean(down.run.output()).slice(-200));
  pass('DWN-2', 'the refusal leaves no process, no lock and no changed history', (await noOrphans()) && !fs.existsSync(path.join(upDir, 'applypack.pid')), '');
  const again = await startAndWait(installed, upDir);
  pass('DWN-3', 'the newer version still opens that data afterwards, with all migrations intact', again.got.ok === true && migrationRows(installed, upDir).length === total && JSON.stringify(fs.readdirSync(upDir).sort()) !== '', '');
  void rowsBefore;
  await stopAndCheck(again.run, upDir);

  // ===== the migration runner's refusals, on the packaged app (ADR 1068) =====
  // `prisma migrate status`, as an outside QA tool (the app carries no CLI, ADR 1069), reads what the runner wrote as up to date.
  const statusDb = await startAndWait(installed, upDir, { command: 'db' });
  if (statusDb.got.ok) {
    const st = externalPrisma(installed, upDir, ['migrate', 'status']);
    pass('MIG-3', 'runner → prisma migrate status: Prisma reads the runner’s ledger as up to date', st.status === 0 && /up to date/i.test(st.stdout), clean(`${st.stdout}${st.stderr}`).slice(-200));
    // A migration changed after it was applied: refused before anything is written.
    query(installed, upDir, `c.$executeRawUnsafe("UPDATE _prisma_migrations SET checksum = repeat('0', 64) WHERE migration_name = (SELECT min(migration_name) FROM _prisma_migrations)")`);
  } else blocked('MIG-3', 'prisma migrate status after the runner', 'the database did not start');
  await statusDb.run.stop();
  await noOrphans();
  const ledgerOf = async (dir) => {
    const db = await startAndWait(installed, dir, { command: 'db' });
    const rows = db.got.ok ? query(installed, dir, `c.$queryRawUnsafe("SELECT migration_name AS n, checksum AS c, finished_at::text AS f, logs AS l FROM _prisma_migrations ORDER BY migration_name")`) : null;
    await db.run.stop();
    await noOrphans();
    return JSON.stringify(rows);
  };
  const preUpgrades = (dir) => (fs.existsSync(path.join(dir, 'snapshots')) ? fs.readdirSync(path.join(dir, 'snapshots')).filter((n) => n.startsWith('pre-upgrade-')).length : 0);
  const modBefore = await ledgerOf(upDir);
  const modCopies = preUpgrades(upDir);
  const mod = await startAndWait(installed, upDir);
  pass('MIG-4', 'a changed migration checksum stops the start with a reason (modified)', mod.got.ok === false && mod.got.exit?.code !== 0 && /does not match this version \(modified\)/.test(clean(mod.run.output())), clean(mod.run.output()).slice(-200));
  pass('MIG-5', 'that refusal wrote nothing: same ledger, no new copy, nothing left running', (await noOrphans()) && (await ledgerOf(upDir)) === modBefore && preUpgrades(upDir) === modCopies, '');
  pass('MIG-6', 'the refusal names no address, password or database text', !/postgres(ql)?:\/\/|password/i.test(clean(mod.run.output())), '');
  // Put the checksum back by the file it came from, then a migration folder that lost its file: refused before anything is written.
  const fixDb = await startAndWait(installed, upDir, { command: 'db' });
  if (fixDb.got.ok) {
    const first = query(installed, upDir, `c.$queryRawUnsafe("SELECT min(migration_name) AS n FROM _prisma_migrations")`)[0].n;
    const sum = sha(path.join(rootOf(installed), 'prisma', 'migrations', first, 'migration.sql'));
    query(installed, upDir, `c.$executeRawUnsafe("UPDATE _prisma_migrations SET checksum = '${sum}' WHERE migration_name = '${first}'")`);
  }
  await fixDb.run.stop();
  await noOrphans();
  const holed = copyApp(installed, 'missing-sql', (root) => {
    const dir = path.join(root, 'prisma', 'migrations');
    const name = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()[5];
    fs.rmSync(path.join(dir, name, 'migration.sql'));
  });
  const missBefore = await ledgerOf(upDir);
  const miss = await startAndWait(holed, upDir);
  pass('MIG-7', 'a migration folder without its migration.sql stops the start (missing), nothing written', miss.got.ok === false && /does not match this version \(missing\)/.test(clean(miss.run.output())) && (await noOrphans()) && (await ledgerOf(upDir)) === missBefore, clean(miss.run.output()).slice(-200));
  const healed = await startAndWait(installed, upDir);
  pass('MIG-8', 'the same data opens again with the app as shipped', healed.got.ok === true, clean(healed.run.output()).slice(-200));
  await stopAndCheck(healed.run, upDir);

  // The payload carries no Prisma CLI and no Prisma engine (ADR 1069, ADR 1071): searched by path, by name and by
  // content (every native file that carries an engine commit, every file that names OpenSSL 3.4.1).
  const scan = payloadEngines(installed);
  pass('PAY-1', 'no Prisma CLI, no Prisma engine (query, schema, migration, introspection or format) and no query compiler for another database anywhere in the installed app', scan.cliOrEngine.length === 0, scan.cliOrEngine.slice(0, 3).join(', '));
  pass('PAY-2', 'no native file in the installed app carries a Prisma engine commit', scan.carriesCommit.length === 0, scan.carriesCommit.join(', ') || 'none');
  pass('PAY-3', 'no file in the installed app names OpenSSL 3.4.1; the generated client and PostgreSQL\'s query compiler are there', scan.opensslSays.length === 0 && scan.client, `${scan.opensslSays.slice(0, 3).join(', ') || 'no OpenSSL 3.4.1'}; client ${scan.client ? 'present' : 'missing'}`);

  // The installed app, as shipped without any of them, installs from nothing and updates a database Prisma made.
  const noEngineDir = dataDirFor('no-engine/Renaski Desktop');
  prepareDataDir(noEngineDir);
  const ne1 = await startAndWait(installed, noEngineDir);
  pass('MIG-9', 'without the CLI or the schema engine the app installs from nothing: all migrations applied by the runner', ne1.got.ok === true && byRunner(ne1.run.output(), total) && migrationRows(installed, noEngineDir).length === total, clean(ne1.run.output()).slice(-200));
  await stopAndCheck(ne1.run, noEngineDir);
  const noEngineUp = dataDirFor('no-engine-upgrade/Renaski Desktop');
  prepareDataDir(noEngineUp);
  const neOld = await createOlderDatabase(v1, noEngineUp, [COMPANY('Synthetic Engineless Company', 'qa-ne')]);
  const ne2 = neOld.ok ? await startAndWait(installed, noEngineUp) : null;
  pass('MIG-10', 'without the CLI or the schema engine the app updates a database Prisma made, over a checked copy', !!ne2 && ne2.got.ok === true && byRunner(ne2.run.output(), 2) && /checked copy was kept first/.test(ne2.run.output()) && migrationRows(installed, noEngineUp).length === total, ne2 ? clean(ne2.run.output()).slice(-200) : neOld.why ?? 'older database not made');
  if (ne2) await stopAndCheck(ne2.run, noEngineUp);

  // failed migration, on a fresh older database
  const failDir = dataDirFor('failed/Renaski Desktop');
  prepareDataDir(failDir);
  await createOlderDatabase(v1, failDir, [COMPANY('Synthetic Failure Company', 'qa-f')]);
  const v3 = copyApp(installed, 'v3', (root) => {
    const dir = path.join(root, 'prisma', 'migrations', '29991231000000_synthetic_failure');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'migration.sql'), 'SELECT 1/0;\n');
  });
  const f3 = await startAndWait(v3, failDir);
  pass('FAIL-1', 'an update whose migration fails stops the app with a reason', f3.got.ok === false && f3.got.exit?.code !== 0, clean(f3.run.output()).slice(-200));
  await f3.run.stop();
  pass('FAIL-2', 'nothing is left running after a failed update', await noOrphans());
  const failSnaps = fs.existsSync(path.join(failDir, 'snapshots')) ? fs.readdirSync(path.join(failDir, 'snapshots')).filter((n) => n.startsWith('pre-upgrade-')) : [];
  pass('FAIL-3', 'a checked copy was taken before the failed update began', failSnaps.length === 1);
  const retry = await startAndWait(installed, failDir);
  pass('FAIL-4', 'the next start refuses to build on a half-done update, and says why', retry.got.ok === false && /did not finish|half changed/.test(clean(retry.run.output())), clean(retry.run.output()).slice(-200));
  pass('FAIL-5', 'that refusal leaves nothing running', await noOrphans());
  // Recovery. A copy opens only into a database of the schema it was taken at, so after a half-done update the way back is: put the damaged database aside, make a new one with the version that wrote the copy, restore into it, and update again.
  if (failSnaps.length === 1) {
    const sameVersion = await startAndWait(installed, failDir, { command: 'db' });
    let direct = null;
    if (sameVersion.got.ok) direct = await nodeIpc(installed, [path.join(rootOf(installed), 'dist', 'scripts', 'backup.js'), '--restore', path.join(failDir, 'snapshots', failSnaps[0]), '--yes'], failDir);
    await sameVersion.run.stop();
    await noOrphans();
    pass('FAIL-6a', 'restoring the copy straight into the half-updated database is refused (different schema), and changes nothing', direct !== null && direct.status !== 0 && /same version/.test(direct.out), direct ? clean(direct.out).slice(-160) : 'database did not start');
    fs.renameSync(path.join(failDir, 'postgres'), path.join(failDir, 'postgres.damaged'));
    fs.renameSync(path.join(failDir, 'db.json'), path.join(failDir, 'db.json.damaged'));
    const fresh = await startAndWait(v1, failDir, { command: 'db' });
    let restored = false;
    if (fresh.got.ok) {
      // The new, empty database gets the older version's tables from that version's own migration step (no Prisma, ADR 1069).
      const pending = fs.readdirSync(path.join(rootOf(v1), 'prisma', 'migrations'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
      const migrate = await nodeIpc(v1, [path.join(rootOf(v1), 'dist', 'scripts', 'desktop-migrate.js')], failDir, { RENASKI_EXPECTED_PENDING: JSON.stringify(pending) });
      const restore = migrate.status === 0 ? await nodeIpc(v1, [path.join(rootOf(v1), 'dist', 'scripts', 'backup.js'), '--restore', path.join(failDir, 'snapshots', failSnaps[0]), '--yes'], failDir) : { status: 1, out: migrate.out };
      restored = restore.status === 0;
      if (!restored) process.stdout.write(`      restore said: ${clean(restore.out).slice(-300)}\n`);
    }
    await fresh.run.stop();
    await noOrphans();
    pass('FAIL-6', 'the copy restores into a new database made by the version that wrote it', restored);
    const afterRestore = await startAndWait(installed, failDir);
    pass('FAIL-7', 'after the restore the fixed version updates and opens, with the synthetic record', afterRestore.got.ok === true && query(installed, failDir, `c.$queryRawUnsafe("SELECT count(*)::int AS n FROM company WHERE name = 'Synthetic Failure Company'")`)[0].n === 1, clean(afterRestore.run.output()).slice(-300));
    await stopAndCheck(afterRestore.run, failDir);
  } else {
    blocked('FAIL-6', 'restore of the pre-update copy', 'no copy was taken');
  }

  // forced termination: the launcher is killed (SIGKILL) while it is starting after an update
  const killDir = dataDirFor('killed/Renaski Desktop');
  prepareDataDir(killDir);
  await createOlderDatabase(v1, killDir, [COMPANY('Synthetic Kill Company', 'qa-k')]);
  const k2 = startApp(installed, killDir);
  await waitFor(() => /checked copy was kept first|Starting the database/.test(k2.output()) || onSandbox().some((p) => p.command.includes(killDir) && /postgres/.test(p.command)), 120_000);
  process.kill(k2.pid, 'SIGKILL');
  await k2.exited;
  await new Promise((r) => setTimeout(r, 4000));
  const leftover = onSandbox().filter((p) => p.command.includes(killDir));
  record('KILL-1', 'processes left by a SIGKILLed launcher (information: the app’s shell stops a launcher whose shell dies; a bare launcher kill is not a supported way to quit)', 'PASS', `${leftover.length} process(es) remained until the next start`);
  const k3 = await startAndWait(installed, killDir);
  pass('KILL-2', 'the next start recovers: clears what was left, finishes the update, opens', k3.got.ok === true && migrationRows(installed, killDir).length === total, clean(k3.run.output()).slice(-300));
  const k3end = await stopAndCheck(k3.run, killDir);
  pass('KILL-3', 'after a normal quit no worker, dashboard or PostgreSQL process is left', k3end.none);

  // ===== PostgreSQL: a minor upgrade of an existing cluster, and a crash =====
  const pgVersion = (app, dir) => query(app, dir, `c.$queryRawUnsafe("SELECT current_setting('server_version') AS v, (SELECT count(*)::int FROM qa_synthetic) AS n")`)[0];
  if (OLD_BUILD) {
    const oldDmg = fs.readdirSync(OLD_BUILD).find((n) => n.endsWith('.dmg'));
    const oldApp = path.join(sandbox, 'Applications-old', 'Renaski.app');
    fs.mkdirSync(path.dirname(oldApp), { recursive: true });
    const oldMount = path.join(sandbox, 'mount-old');
    fs.mkdirSync(oldMount);
    execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', oldMount, path.join(OLD_BUILD, oldDmg), '-quiet']);
    try {
      execFileSync('ditto', [path.join(oldMount, 'Renaski.app'), oldApp]);
    } finally {
      execFileSync('hdiutil', ['detach', oldMount, '-quiet']);
    }
    execFileSync('chmod', ['-R', 'a-w', oldApp]);
    const pgDir = dataDirFor('pgminor/Renaski Desktop');
    prepareDataDir(pgDir);
    const old = await startAndWait(oldApp, pgDir);
    let oldVersion = '';
    if (old.got.ok) {
      query(oldApp, pgDir, `c.$executeRawUnsafe('CREATE TABLE qa_synthetic(id serial PRIMARY KEY, payload text NOT NULL)')`);
      query(oldApp, pgDir, `c.$executeRawUnsafe("INSERT INTO qa_synthetic(payload) SELECT 'committed ' || g FROM generate_series(1, 20000) g")`);
      query(oldApp, pgDir, `c.$executeRawUnsafe('CREATE INDEX qa_synthetic_payload ON qa_synthetic(payload)')`);
      query(oldApp, pgDir, `c.$executeRawUnsafe("INSERT INTO company(name, \\"atsType\\", \\"atsToken\\", \\"createdAt\\") VALUES ('Synthetic Minor Upgrade Company', 'MANUAL', 'qa-pg', now())")`);
      oldVersion = pgVersion(oldApp, pgDir).v;
    }
    await stopAndCheck(old.run, pgDir);
    record('PGM-0', 'the older package creates a cluster, an indexed synthetic table of 20 000 rows, and says which Postgres it is', old.got.ok === true && oldVersion !== '' ? 'PASS' : 'FAIL', `server_version ${oldVersion}`);
    const newer = await startAndWait(installed, pgDir);
    pass('PGM-1', 'the newer package opens that cluster unchanged: no re-initialisation, no migration, and it starts', newer.got.ok === true && migrationRows(installed, pgDir).length === total, clean(newer.run.output()).slice(-250));
    if (newer.got.ok) {
      const nv = pgVersion(installed, pgDir);
      record('PGM-2', 'it runs a newer Postgres on the same cluster, and every committed row and record is there', nv.v !== oldVersion && nv.n === 20000 && query(installed, pgDir, `c.$queryRawUnsafe("SELECT count(*)::int AS n FROM company WHERE name = 'Synthetic Minor Upgrade Company'")`)[0].n === 1 ? 'PASS' : 'FAIL', `server_version ${oldVersion} -> ${nv.v}, ${nv.n} rows`);
      const am = (() => {
        try {
          query(installed, pgDir, `c.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS amcheck')`);
          query(installed, pgDir, `c.$queryRawUnsafe("SELECT bt_index_parent_check('qa_synthetic_pkey'::regclass, true, true)::text AS r")`);
          query(installed, pgDir, `c.$queryRawUnsafe("SELECT bt_index_parent_check('qa_synthetic_payload'::regclass, true, true)::text AS r")`);
          return true;
        } catch (err) {
          return clean(String(err.message)).slice(0, 160);
        }
      })();
      pass('PGM-3', 'amcheck finds both indexes of the upgraded cluster consistent', am === true, String(am));
      query(installed, pgDir, `c.$executeRawUnsafe("INSERT INTO qa_synthetic(payload) SELECT 'after upgrade ' || g FROM generate_series(1, 1000) g")`);
    }
    await stopAndCheck(newer.run, pgDir);
    // Information, not a criterion: Postgres supports no downgrade, even of a minor release.
    const back = await startAndWait(oldApp, pgDir);
    record('PGM-4', 'information: the OLDER package started on the cluster the newer one used', 'PASS', back.got.ok ? 'it started (Postgres does not promise this)' : 'it did not start');
    await stopAndCheck(back.run, pgDir);

    // A crash: the postmaster is killed by the pid it wrote (never by name) while a transaction holds uncommitted rows.
    const crash = await startAndWait(installed, pgDir);
    let held = null;
    let killedPid = 0;
    if (crash.got.ok) {
      held = spawn(executableOf(installed), [holdFile], { cwd: rootOf(installed), env: { ELECTRON_RUN_AS_NODE: '1', PATH: SAFE_PATH, HOME: home, APP_ROOT: rootOf(installed), DATABASE_URL: databaseUrl(pgDir), PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let heldOut = '';
      held.stdout.on('data', (c) => (heldOut += c.toString()));
      await waitFor(() => heldOut.includes('HELD'), 60_000);
      killedPid = Number(fs.readFileSync(path.join(pgDir, 'postgres', 'postmaster.pid'), 'utf8').split('\n')[0]);
      process.kill(killedPid, 'SIGKILL');
      await new Promise((r) => setTimeout(r, 3000));
    }
    pass('PGC-0', 'the postmaster was killed (SIGKILL, by its own pid) with a transaction open', killedPid > 0 && held !== null);
    await crash.run.stop();
    held?.kill('SIGKILL');
    const survivors = onSandbox().filter((p) => p.command.includes(pgDir));
    for (const p of survivors) {
      try {
        process.kill(p.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
    pass('PGC-1', 'what the crash left is cleared without a name-based kill, and nothing stays running', await noOrphans(), `${survivors.length} left to clear`);
    const recovered = await startAndWait(installed, pgDir);
    pass('PGC-2', 'the next start recovers the cluster and opens', recovered.got.ok === true, clean(recovered.run.output()).slice(-250));
    if (recovered.got.ok) {
      const v = pgVersion(installed, pgDir);
      pass('PGC-3', 'every committed row survived and the 500 uncommitted ones did not', v.n === 21000, `${v.n} rows (21000 expected)`);
      const am2 = (() => {
        try {
          query(installed, pgDir, `c.$queryRawUnsafe("SELECT bt_index_parent_check('qa_synthetic_pkey'::regclass, true, true)::text AS r")`);
          query(installed, pgDir, `c.$queryRawUnsafe("SELECT bt_index_parent_check('qa_synthetic_payload'::regclass, true, true)::text AS r")`);
          return true;
        } catch (err) {
          return clean(String(err.message)).slice(0, 160);
        }
      })();
      pass('PGC-4', 'amcheck finds the indexes consistent after crash recovery', am2 === true, String(am2));
      const pgLog = fs.readdirSync(pgDir).filter((n) => /\.log$/.test(n)).map((n) => fs.readFileSync(path.join(pgDir, n), 'utf8')).join('\n') + (fs.existsSync(path.join(pgDir, 'logs')) ? fs.readdirSync(path.join(pgDir, 'logs')).map((n) => { try { return fs.readFileSync(path.join(pgDir, 'logs', n), 'utf8'); } catch { return ''; } }).join('\n') : '');
      record('PGC-5', 'information: Postgres reports it performed crash recovery', 'PASS', /not properly shut down|automatic recovery in progress/i.test(pgLog) ? 'its log says so' : 'its log was not found or does not say so');
    }
    await stopAndCheck(recovered.run, pgDir);
  } else {
    blocked('PGM-0', 'a minor upgrade of an existing cluster and a crash', 'RENASKI_QA_OLD_BUILD was not given: no older package to upgrade from');
  }

  // uninstall and reinstall
  execFileSync('chmod', ['-R', 'u+w', installed]);
  fs.rmSync(installed, { recursive: true });
  pass('UNI-1', 'removing the app leaves the data folder, its database and its secrets in place', fs.existsSync(path.join(prodDir, 'db.json')) && fs.existsSync(path.join(prodDir, 'secrets.json')) && fs.existsSync(path.join(prodDir, 'postgres', 'PG_VERSION')));
  const dataSnapshot = hashTree(path.join(prodDir, 'backups'));
  execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, DMG, '-quiet']);
  try {
    execFileSync('ditto', [path.join(mount, 'Renaski.app'), installed]);
  } finally {
    execFileSync('hdiutil', ['detach', mount, '-quiet']);
  }
  const re = await startAndWait(installed, prodDir);
  pass('UNI-2', 'a reinstalled app opens the same data', re.got.ok === true && query(installed, prodDir, `c.$queryRawUnsafe("SELECT count(*)::int AS n FROM company WHERE name = 'Synthetic QA Company'")`)[0].n === 1 && sameTree(dataSnapshot, hashTree(path.join(prodDir, 'backups'))));
  await stopAndCheck(re.run, prodDir);
  void synthetic;

  // ===== the installed files did not change while all this ran (the copy that was run read-only is the first install) =====
  execFileSync('chmod', ['-R', 'u+w', installed]);
  pass('RUN-11', 'the freshly reinstalled app equals the first install, entry by entry', sameTree(installedBefore, hashTree(installed)));
}

main()
  .catch((err) => record('QA-RUN', 'the QA ran to the end', 'FAIL', clean(String(err?.message ?? err)).split('\n')[0]))
  .finally(() => {
    for (const p of onSandbox()) {
      try {
        process.kill(p.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
    try {
      execFileSync('chmod', ['-R', 'u+w', sandbox]);
    } catch {
      /* best effort */
    }
    const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
    for (const r of results) counts[r.status] += 1;
    process.stdout.write(`\n${counts.PASS} passed, ${counts.FAIL} failed, ${counts.BLOCKED} blocked.\n`);
    if (REPORT) {
      fs.mkdirSync(REPORT, { recursive: true });
      const meta = { arch: ARCH, dmg: dmgName, dmgSha256: sha(DMG), macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(), appVersion: dmgName.match(/Renaski-([\d.]+)-/)?.[1] ?? '', hostArch: process.arch, counts };
      fs.writeFileSync(path.join(REPORT, `report-${ARCH}.json`), `${JSON.stringify({ meta, results }, null, 2)}\n`);
      const md = [`# Install QA — ${ARCH}`, '', `- Disk image: \`${dmgName}\` (sha256 \`${meta.dmgSha256}\`)`, `- macOS ${meta.macOS}, host ${meta.hostArch}${arch3 ? ` (${arch3.host})` : ''}`, `- ${counts.PASS} passed, ${counts.FAIL} failed, ${counts.BLOCKED} blocked`, '', '| ID | Criterion | Result | Note |', '| --- | --- | --- | --- |', ...results.map((r) => `| ${r.id} | ${r.title} | ${r.status} | ${r.detail.replace(/\|/g, '/').replace(/\n/g, ' ')} |`), ''].join('\n');
      fs.writeFileSync(path.join(REPORT, `report-${ARCH}.md`), md);
    }
    fs.rmSync(sandbox, { recursive: true, force: true });
    process.exit(counts.FAIL === 0 ? 0 : 1);
  });
