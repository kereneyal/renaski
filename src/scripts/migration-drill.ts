// `npm run drill:migrations [-- --out <report.json>]`
//
// The proof for the migration runner (ADR 1067, wired to every start in ADR 1071).
// ACCEPTANCE is the app's own start path: `migrate-start.ts:applyServerSchema`
// (what `init.ts` calls on npm start, Docker and the desktop check), or its
// process form `migration-runner/cli.ts`. It runs on throwaway databases of a
// throwaway PostgreSQL cluster this drill starts (the bundled 16.16 binaries,
// loopback, a temporary folder). Where the Prisma CLI behaves as the runner
// must (scenarios 1–6, 10–12), its result is the oracle the runner is compared
// with; scenarios 7–9 are judged on the runner's own invariants, because the
// Prisma 7 CLI keeps a failing file's earlier statements (ADR 1071), and that
// difference is recorded as a characterization line, never as a pass. The
// comparison of the schema and data is:
//   - the schema, as `pg_dump --schema-only` prints it (normalized) when a
//     pg_dump of the bundled server's own major.minor is found (pg-dump-select.ts;
//     DRILL_REQUIRE_PG_DUMP=1 stops the drill without one), and always as a catalog
//     fingerprint (columns, constraints, indexes, enums and their order,
//     sequences, views, functions, triggers, extensions);
//   - the data the migrations wrote, minus columns whose value is the clock's
//     or a random uuid;
//   - `_prisma_migrations`, row by row in started_at order, minus id,
//     started_at and finished_at (a uuid and two clock readings), with `logs`
//     compared by the database error code it records;
//   - `prisma migrate status` on both.
// Any difference fails the drill. Where the runner refuses more than Prisma
// does (ADR 1067), the scenario records Prisma's own outcome beside it.
//
// Nothing here touches a real install: no data folder, no secret store, no
// launcher. The cluster is stopped by the data folder this drill created and
// the processes it kills are only the ones it started.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync, appendFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { binaries, CONF_LINES, firstLinePid, pgCtlStartArgs, pgCtlStopArgs, platformPackage } from '../local/postgres-setup';
import { prismaCliScript } from '../prisma-cli';
import { PRISMA_CLI_ENV } from '../prisma-env';
import { applyServerSchema, MigrationStopError, reportOf } from '../migrate-start';
import { choosePgDump, parsePgVersion, pgDumpCandidates, pgDumpDecision, type PgDumpChoice, type PgDumpProbe, type PgVersion } from './pg-dump-select';

const REPO = path.resolve(__dirname, '..', '..');
const MIGRATIONS = path.join(REPO, 'prisma', 'migrations');
const USER = 'drill';
const WAIT_MS = 60_000;

// ---------------------------------------------------------------------------
// The cluster.

interface Cluster {
  root: string;
  pgdata: string;
  pgCtl: string;
  port: number;
  url(db: string): string;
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
  if (!pkg) throw new Error(`no bundled PostgreSQL for ${process.platform}-${process.arch}`);
  return path.resolve(path.dirname(require.resolve(pkg)), '..');
}

async function startCluster(): Promise<Cluster> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'renaski-migration-drill-'));
  const pgdata = path.join(root, 'pgdata');
  const { initdb, pgCtl } = binaries(packageRoot(), process.platform);
  execFileSync(initdb, [`--pgdata=${pgdata}`, '--auth=trust', `--username=${USER}`, '--encoding=UTF8', '--locale=C.UTF-8'], { stdio: 'ignore' });
  appendFileSync(path.join(pgdata, 'postgresql.conf'), CONF_LINES);
  const port = await freePort();
  execFileSync(pgCtl, pgCtlStartArgs(pgdata, path.join(root, 'postgres.log'), port), { stdio: 'ignore' });
  return { root, pgdata, pgCtl, port, url: (db) => `postgresql://${USER}@127.0.0.1:${port}/${db}` };
}

async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

// ---------------------------------------------------------------------------
// Migration folders for one scenario.

const ALL: string[] = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

/** The order the migrations reached main, which is the order installs were upgraded through. */
function additionOrder(): string[] {
  const file = JSON.parse(readFileSync(path.join(__dirname, 'migration-runner', 'addition-order.json'), 'utf8')) as { order: string[] };
  const known = file.order.filter((n) => ALL.includes(n));
  return [...known, ...ALL.filter((n) => !known.includes(n))];
}

interface FixtureOptions {
  extra?: { name: string; sql: string }[];
  edit?: Record<string, (sql: string) => string>;
  withoutSql?: string[];
}

let fixtureCount = 0;
function fixture(cluster: Cluster, names: readonly string[], options: FixtureOptions = {}): { root: string; schema: string; dir: string } {
  const root = path.join(cluster.root, 'fx', `${++fixtureCount}`);
  const dir = path.join(root, 'prisma', 'migrations');
  mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(REPO, 'prisma', 'schema.prisma'), path.join(root, 'prisma', 'schema.prisma'));
  copyFileSync(path.join(MIGRATIONS, 'migration_lock.toml'), path.join(dir, 'migration_lock.toml'));
  for (const name of names) {
    mkdirSync(path.join(dir, name));
    if (options.withoutSql?.includes(name)) continue;
    const sql = readFileSync(path.join(MIGRATIONS, name, 'migration.sql'), 'utf8');
    writeFileSync(path.join(dir, name, 'migration.sql'), options.edit?.[name] ? options.edit[name](sql) : sql);
  }
  for (const { name, sql } of options.extra ?? []) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, 'migration.sql'), sql);
  }
  // Prisma 7 reads the address and the migrations folder from a config (ADR 1071): one per fixture, for its own folder.
  writeFileSync(
    path.join(root, 'prisma.config.mjs'),
    `export default { schema: ${JSON.stringify(path.join(root, 'prisma', 'schema.prisma'))}, migrations: { path: ${JSON.stringify(dir)} }, datasource: { url: process.env.DATABASE_URL } };\n`,
  );
  return { root, schema: path.join(root, 'prisma', 'schema.prisma'), dir };
}

// ---------------------------------------------------------------------------
// The two deployers.

interface Outcome {
  ok: boolean;
  /** prisma: the P-codes it printed; runner: refused / failed / lock-timeout / error. */
  kind: string;
  detail: string;
  /** How many migrations this process applied, when it says. */
  applied?: number;
}

function minimalEnv(url: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    DATABASE_URL: url,
    NO_COLOR: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    ...PRISMA_CLI_ENV,
  };
}

function spawnPrisma(args: string[], fx: { root: string; schema: string }, url: string, detached = false): ChildProcess {
  return spawn(process.execPath, [prismaCliScript(), ...args, '--config', path.join(fx.root, 'prisma.config.mjs'), '--schema', fx.schema], {
    cwd: fx.root,
    env: minimalEnv(url),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  });
}

function spawnRunner(fx: { dir: string }, url: string, detached = false): ChildProcess {
  return spawn(process.execPath, ['--import', 'tsx', path.join(__dirname, 'migration-runner', 'cli.ts'), '--dir', fx.dir], {
    cwd: REPO,
    env: minimalEnv(url),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  });
}

function finished(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string }> {
  let out = '';
  child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (out += d.toString()));
  return new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, out })));
}

function prismaOutcome(r: { code: number | null; out: string }): Outcome {
  const codes = [...new Set(r.out.match(/\bP\d{4}\b/g) ?? [])].sort().join(',');
  const kind = r.code === 0 ? 'ok' : codes || (/advisory lock/i.test(r.out) ? 'lock-timeout' : 'error');
  const applied = r.code === 0 ? (r.out.match(/└─ \d{14}_[a-z0-9_]+\//g) ?? []).length : undefined;
  return { ok: r.code === 0, kind, detail: lastLines(r.out, 6), applied };
}

function runnerChildOutcome(r: { code: number | null; out: string }): Outcome {
  const line = r.out.trim().split('\n').reverse().find((l) => l.startsWith('{'));
  if (!line) return { ok: false, kind: 'error', detail: lastLines(r.out, 6) };
  const parsed = JSON.parse(line) as { ok: boolean; kind?: string; message?: string; applied?: string[] };
  return { ok: parsed.ok, kind: parsed.ok ? 'ok' : (parsed.kind ?? 'error'), detail: parsed.message ?? '', applied: parsed.applied?.length };
}

async function prismaDeploy(fx: { root: string; schema: string }, url: string): Promise<Outcome> {
  return prismaOutcome(await finished(spawnPrisma(['migrate', 'deploy'], fx, url)));
}

async function prisma(args: string[], fx: { root: string; schema: string }, url: string): Promise<{ code: number | null; out: string }> {
  return finished(spawnPrisma(args, fx, url));
}

/** The app's own start path (`migrate-start.ts:applyServerSchema`, which `init.ts` calls): the acceptance path of this drill. */
async function runnerDeploy(fx: { dir: string }, url: string): Promise<Outcome> {
  try {
    const r = await applyServerSchema({ databaseUrl: url, migrationsDir: fx.dir });
    return { ok: true, kind: 'ok', detail: `${r.applied.length} applied` };
  } catch (err) {
    const report = err instanceof MigrationStopError ? err.report : reportOf(err);
    if (report.ok) return { ok: false, kind: 'error', detail: 'no report' };
    if (report.kind === 'refused') return { ok: false, kind: 'refused', detail: report.refusals.map((x) => `${x.kind}:${x.migration ?? ''}`).join(' ') };
    if (report.kind === 'failed') return { ok: false, kind: 'failed', detail: `${report.migration} ${report.code}` };
    if (report.kind === 'lock-timeout') return { ok: false, kind: 'lock-timeout', detail: 'lock-timeout' };
    return { ok: false, kind: report.kind, detail: report.kind === 'error' ? report.code : report.kind };
  }
}

function lastLines(text: string, n: number): string {
  return text.trim().split('\n').slice(-n).join(' | ');
}

// ---------------------------------------------------------------------------
// What a database holds, for comparison.

interface Snapshot {
  dump: string | null;
  catalog: string;
  data: string;
  ledger: string[];
}

/** `--version` of one program: its output, or null and why it could not be run. */
function probe(file: string): PgDumpProbe {
  try {
    return { path: file, output: execFileSync(file, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) };
  } catch (err) {
    return { path: file, output: null, error: (err as NodeJS.ErrnoException).code ?? 'failed' };
  }
}

/** The version of the bundled server the drill's cluster runs (pg-dump-select.ts: the dump must be that release's). */
function serverVersion(): PgVersion | null {
  const { initdb } = binaries(packageRoot(), process.platform);
  const out = probe(path.join(path.dirname(initdb), process.platform === 'win32' ? 'postgres.exe' : 'postgres')).output;
  return out === null ? null : parsePgVersion(out);
}

function findPgDump(server: PgVersion): PgDumpChoice {
  const list = (dir: string) => (existsSync(dir) ? readdirSync(dir) : null);
  return choosePgDump(server, pgDumpCandidates(list).map(probe));
}

/** Set by main() before the first comparison: the exact-version pg_dump, or null for the catalog fingerprint alone. */
let PG_DUMP: string | null = null;

function normalizedDump(url: string): string | null {
  if (!PG_DUMP) return null;
  const out = execFileSync(PG_DUMP, ['--schema-only', '--no-owner', '--no-privileges', url], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.startsWith('--') && !l.startsWith('SET ') && !l.startsWith('SELECT pg_catalog.set_config') && !/^\\(un)?restrict /.test(l))
    .join('\n');
}

async function catalog(c: Client): Promise<string> {
  const q = async (sql: string) => (await c.query(sql)).rows.map((r) => JSON.stringify(r)).sort();
  const parts = {
    columns: await q(
      `SELECT table_name, column_name, ordinal_position, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale FROM information_schema.columns WHERE table_schema = 'public'`,
    ),
    constraints: await q(
      `SELECT conrelid::regclass::text AS rel, conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace`,
    ),
    indexes: await q(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`),
    enums: await q(
      `SELECT t.typname, e.enumlabel, e.enumsortorder FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typnamespace = 'public'::regnamespace`,
    ),
    sequences: await q(`SELECT sequence_name, data_type, start_value, increment FROM information_schema.sequences WHERE sequence_schema = 'public'`),
    views: await q(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public'`),
    functions: await q(`SELECT proname, pg_get_functiondef(oid) AS def FROM pg_proc WHERE pronamespace = 'public'::regnamespace`),
    triggers: await q(`SELECT tgrelid::regclass::text AS rel, tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE NOT tgisinternal`),
    extensions: await q(`SELECT extname FROM pg_extension`),
  };
  return JSON.stringify(parts);
}

/** Every table but the ledger, its rows as text, without columns the clock or a random uuid fills. */
async function data(c: Client): Promise<string> {
  const tables = (await c.query<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`)).rows;
  const lines: string[] = [];
  for (const { t } of tables) {
    const cols = (
      await c.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1
           AND data_type NOT IN ('timestamp without time zone', 'timestamp with time zone', 'date')
           AND coalesce(column_default, '') !~* '(now\\(\\)|current_timestamp|gen_random_uuid|random\\()'
         ORDER BY ordinal_position`,
        [t],
      )
    ).rows.map((r) => quote(r.column_name));
    const select = cols.length > 0 ? cols.join(', ') : 'NULL';
    const r = await c.query<{ n: string; h: string }>(
      `SELECT count(*)::text AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS h FROM (SELECT ${select} FROM ${quote(t)}) x`,
    );
    lines.push(`${t}: ${r.rows[0]?.n} rows ${r.rows[0]?.h}`);
  }
  return lines.join('\n');
}

/** The ledger without its uuid and clock readings; logs reduced to the error code they record. */
async function ledger(c: Client): Promise<string[]> {
  const exists = (await c.query(`SELECT to_regclass('public._prisma_migrations') AS t`)).rows[0]?.t;
  if (!exists) return ['(no ledger)'];
  const rows = await c.query<{
    migration_name: string;
    checksum: string;
    applied_steps_count: number;
    finished: boolean;
    rolled_back: boolean;
    logs: string | null;
  }>(
    `SELECT migration_name, checksum, applied_steps_count, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back, logs FROM _prisma_migrations ORDER BY started_at, migration_name`,
  );
  return rows.rows.map((r) => {
    const code = r.logs === null ? 'null' : (/Database error code: (\S+)/.exec(r.logs)?.[1] ?? (r.logs === '' ? "''" : 'text'));
    return `${r.migration_name} ${r.checksum} steps=${r.applied_steps_count} finished=${r.finished} rolledBack=${r.rolled_back} logs=${code}`;
  });
}

async function snapshot(cluster: Cluster, db: string): Promise<Snapshot> {
  return withClient(cluster.url(db), async (c) => ({ dump: normalizedDump(cluster.url(db)), catalog: await catalog(c), data: await data(c), ledger: await ledger(c) }));
}

function firstDifference(a: string, b: string): string {
  const al = a.split('\n');
  const bl = b.split('\n');
  for (let i = 0; i < Math.max(al.length, bl.length); i++) if (al[i] !== bl[i]) return `line ${i + 1}: «${(al[i] ?? '').slice(0, 160)}» vs «${(bl[i] ?? '').slice(0, 160)}»`;
  return 'equal';
}

function differences(a: Snapshot, b: Snapshot): string[] {
  const out: string[] = [];
  if (a.dump !== null && b.dump !== null && a.dump !== b.dump) out.push(`pg_dump differs: ${firstDifference(a.dump, b.dump)}`);
  if (a.catalog !== b.catalog) out.push(`catalog differs: ${firstDifference(a.catalog.replace(/","/g, '"\n"'), b.catalog.replace(/","/g, '"\n"'))}`);
  if (a.data !== b.data) out.push(`data differs: ${firstDifference(a.data, b.data)}`);
  if (a.ledger.join('\n') !== b.ledger.join('\n')) out.push(`ledger differs: ${firstDifference(a.ledger.join('\n'), b.ledger.join('\n'))}`);
  return out;
}

/** `prisma migrate status`, with the lines that name the database or the folder taken out. */
async function status(fx: { root: string; schema: string }, url: string): Promise<string> {
  const r = await prisma(['migrate', 'status'], fx, url);
  const text = r.out
    .split('\n')
    .filter((l) => l.trim() !== '' && !/Datasource|Prisma schema loaded|Environment variables|prisma\.config|Loaded Prisma config/.test(l))
    .join('\n');
  return `exit=${r.code}\n${text}`;
}

// ---------------------------------------------------------------------------
// The scenarios.

interface Result {
  id: number;
  title: string;
  pass: boolean;
  notes: string[];
}

const results: Result[] = [];
const characterization: string[] = [];

/** The Prisma CLI on the failing migration: whether its statements before the error are kept, and how its retry is refused. */
async function characterizePrisma(cluster: Cluster): Promise<string> {
  const fxFail = fixture(cluster, ALL, { extra: [{ name: '29990102000000_drill_fails', sql: 'CREATE TABLE "drill_partial" ("id" INTEGER);\nINSERT INTO "drill_partial" VALUES (1);\nSELECT 1 / 0;\nCREATE TABLE "drill_after" ("id" INTEGER);\n' }] });
  const db = await createDb(cluster, 'char_prisma', 's1_prisma');
  const first = await prismaDeploy(fxFail, cluster.url(db));
  const kept = await withClient(cluster.url(db), async (c) => (await c.query(`SELECT to_regclass('public.drill_partial') AS t`)).rows[0]?.t !== null);
  const retry = await prismaDeploy(fxFail, cluster.url(db));
  const line = `Prisma 7 CLI (characterization, not acceptance): failing migration → ${first.kind}; statements before the error ${kept ? 'KEPT (the runner undoes them)' : 'not kept'}; retry → ${retry.kind}`;
  process.stdout.write(`${line}\n`);
  return line;
}
const databases = new Set<string>();

async function createDb(cluster: Cluster, name: string, template?: string): Promise<string> {
  await withClient(cluster.url('postgres'), (c) => c.query(`CREATE DATABASE ${quote(name)}${template ? ` TEMPLATE ${quote(template)}` : ''}`));
  databases.add(name);
  return name;
}

async function dropDb(cluster: Cluster, name: string): Promise<void> {
  await withClient(cluster.url('postgres'), (c) => c.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`));
  databases.delete(name);
}

async function compareDbs(cluster: Cluster, a: string, b: string, fx: { root: string; schema: string } | null, notes: string[]): Promise<boolean> {
  const diff = differences(await snapshot(cluster, a), await snapshot(cluster, b));
  notes.push(...diff);
  if (fx) {
    const sa = await status(fx, cluster.url(a));
    const sb = await status(fx, cluster.url(b));
    if (sa !== sb) {
      notes.push(`migrate status differs: ${firstDifference(sa, sb)}`);
      return false;
    }
  }
  return diff.length === 0;
}

function expectOutcome(label: string, got: Outcome, want: (o: Outcome) => boolean, notes: string[]): boolean {
  notes.push(`${label}: ${got.kind}${got.detail ? ` (${got.detail.slice(0, 220)})` : ''}`);
  return want(got);
}

async function scenario(id: number, title: string, fn: (notes: string[]) => Promise<boolean>): Promise<void> {
  const notes: string[] = [];
  const started = Date.now();
  let pass = false;
  try {
    pass = await fn(notes);
  } catch (err) {
    notes.push(`threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
  notes.push(`${((Date.now() - started) / 1000).toFixed(1)}s`);
  results.push({ id, title, pass, notes });
  process.stdout.write(`${pass ? 'PASS' : 'FAIL'} ${id}. ${title}\n${notes.map((n) => `     ${n}`).join('\n')}\n`);
}

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Kill one process group this drill started, by the pid it was given. */
function killGroup(child: ChildProcess): void {
  if (child.pid) process.kill(-child.pid, 'SIGKILL');
}

async function main(): Promise<number> {
  const outAt = process.argv.indexOf('--out');
  const reportPath = outAt >= 0 ? process.argv[outAt + 1] : undefined;
  const server = serverVersion();
  const decision = pgDumpDecision(server, server ? findPgDump(server) : null, process.env.DRILL_REQUIRE_PG_DUMP === '1');
  if (!decision.ok) {
    process.stderr.write(`${decision.line}\n`);
    return 1;
  }
  PG_DUMP = decision.pgDump;
  process.stdout.write(`${decision.line}\n`);

  const cluster = await startCluster();
  const postmaster = firstLinePid(readFileSync(path.join(cluster.pgdata, 'postmaster.pid'), 'utf8'));
  process.stdout.write(`cluster: port ${cluster.port}, postmaster ${postmaster}, ${ALL.length} migrations\n`);
  const fxAll = fixture(cluster, ALL);

  try {
    // 1. Fresh install.
    await scenario(1, 'fresh install with all current migrations', async (notes) => {
      const a = await createDb(cluster, 's1_prisma');
      const b = await createDb(cluster, 's1_runner');
      const ok1 = expectOutcome('prisma', await prismaDeploy(fxAll, cluster.url(a)), (o) => o.ok, notes);
      const ok2 = expectOutcome('runner', await runnerDeploy(fxAll, cluster.url(b)), (o) => o.ok, notes);
      const st = await status(fxAll, cluster.url(b));
      notes.push(`status: ${st.split('\n').slice(-1)[0]}`);
      // The CI form (`migrate diff --from-config-datasource --to-schema <schema> --exit-code`), with no `--schema` of the drill's own.
      const diff = await finished(
        spawn(process.execPath, [prismaCliScript(), 'migrate', 'diff', '--from-config-datasource', '--to-schema', fxAll.schema, '--exit-code', '--config', path.join(fxAll.root, 'prisma.config.mjs')], {
          cwd: fxAll.root,
          env: minimalEnv(cluster.url(b)),
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      );
      notes.push(`migrate diff after the runner: exit ${diff.code}${diff.code === 0 ? ' (no difference)' : ` ${lastLines(diff.out, 3)}`}`);
      return ok1 && ok2 && (await compareDbs(cluster, a, b, fxAll, notes)) && /up to date/i.test(st) && diff.code === 0;
    });
    const REFERENCE = 's1_prisma';

    // 2. Upgrades from historical checkpoints, rebuilt in the order migrations reached main.
    await scenario(2, 'upgrades from historical checkpoints (incl. the 8 out-of-name-order additions, one release behind, and already current)', async (notes) => {
      const order = additionOrder();
      const outOfOrder: number[] = [];
      let max = '';
      order.forEach((n, i) => {
        if (n < max) outOfOrder.push(i);
        if (n > max) max = n;
      });
      // order.length - 1: the newest migration alone, as an install one release behind upgrades;
      // order.length: an install already current, where both must apply nothing.
      const points = [...new Set([1, 25, 50, 75, 100, 125, 140, ...outOfOrder, order.length - 1, order.length])]
        .filter((k) => k > 0 && k <= order.length)
        .sort((x, y) => x - y);
      notes.push(`checkpoints (prefix lengths in addition order): ${points.join(', ')}`);
      const hist = await createDb(cluster, 's2_history');
      let pass = true;
      for (const k of points) {
        const fx = fixture(cluster, order.slice(0, k));
        const o = await prismaDeploy(fx, cluster.url(hist));
        if (!o.ok) {
          notes.push(`building checkpoint ${k}: prisma ${o.kind} ${o.detail}`);
          return false;
        }
        const snap = await createDb(cluster, `s2_cp_${k}`, hist);
        const a = await createDb(cluster, `s2_${k}_prisma`, snap);
        const b = await createDb(cluster, `s2_${k}_runner`, snap);
        const pa = await prismaDeploy(fxAll, cluster.url(a));
        const pb = await runnerDeploy(fxAll, cluster.url(b));
        const local: string[] = [];
        const same = pa.ok && pb.ok && (await compareDbs(cluster, a, b, fxAll, local));
        notes.push(`checkpoint ${k}: prisma ${pa.kind}, runner ${pb.kind} (${pb.detail}) → ${same ? 'identical' : 'DIFFERENT'}`);
        notes.push(...local);
        pass &&= same;
        await dropDb(cluster, a);
        await dropDb(cluster, b);
        await dropDb(cluster, snap);
      }
      return pass;
    });

    // 3. Every migration with ALTER TYPE … ADD VALUE, applied alone onto the state just before it.
    await scenario(3, 'every migration containing ALTER TYPE … ADD VALUE', async (notes) => {
      const addValue = ALL.filter((n) => /ADD VALUE/i.test(readFileSync(path.join(MIGRATIONS, n, 'migration.sql'), 'utf8')));
      notes.push(`${addValue.length} migrations`);
      const hist = await createDb(cluster, 's3_history');
      let pass = true;
      for (const m of addValue) {
        const i = ALL.indexOf(m);
        const before = fixture(cluster, ALL.slice(0, i));
        const through = fixture(cluster, ALL.slice(0, i + 1));
        const built = await prismaDeploy(before, cluster.url(hist));
        if (!built.ok) {
          notes.push(`building state before ${m}: ${built.kind}`);
          return false;
        }
        const a = await createDb(cluster, 's3_prisma', hist);
        const b = await createDb(cluster, 's3_runner', hist);
        const pa = await prismaDeploy(through, cluster.url(a));
        const pb = await runnerDeploy(through, cluster.url(b));
        const local: string[] = [];
        const same = pa.ok === pb.ok && (await compareDbs(cluster, a, b, through, local));
        if (!same || !pa.ok) notes.push(`${m}: prisma ${pa.kind}, runner ${pb.kind}`, ...local);
        pass &&= same && pa.ok;
        await dropDb(cluster, a);
        await dropDb(cluster, b);
      }
      notes.push(pass ? 'all identical, all applied' : 'see above');
      return pass;
    });

    // 4. Multi-statement migrations: the real ones are in 1–3; these add the shapes the folder does not have yet.
    await scenario(4, 'multi-statement migrations (enum created and extended, DO block, explicit BEGIN/COMMIT)', async (notes) => {
      const multi = ALL.filter((n) => (readFileSync(path.join(MIGRATIONS, n, 'migration.sql'), 'utf8').match(/;\s*$/gm) ?? []).length > 1).length;
      notes.push(`${multi} of the ${ALL.length} real migrations hold more than one statement (covered by 1–3)`);
      const fx = fixture(cluster, ALL, {
        extra: [
          {
            name: '29990101000000_drill_multi_statement',
            sql: [
              'CREATE TABLE "drill_multi_a" ("id" INTEGER PRIMARY KEY);',
              'INSERT INTO "drill_multi_a" VALUES (1), (2);',
              'CREATE TYPE "DrillMood" AS ENUM (\'calm\');',
              'ALTER TYPE "DrillMood" ADD VALUE \'busy\';',
              'CREATE TABLE "drill_multi_b" ("id" INTEGER, "mood" "DrillMood" NOT NULL DEFAULT \'calm\');',
              '-- a comment; with a semicolon in it',
              'INSERT INTO "drill_multi_b" ("id") SELECT "id" FROM "drill_multi_a";',
              'DO $$ BEGIN PERFORM 1; END $$;',
              '',
            ].join('\n'),
          },
          {
            name: '29990101000001_drill_explicit_transaction',
            sql: 'BEGIN;\nCREATE TABLE "drill_tx_a" ("id" INTEGER);\nCOMMIT;\nCREATE TABLE "drill_tx_b" ("id" INTEGER);\n',
          },
        ],
      });
      const a = await createDb(cluster, 's4_prisma', REFERENCE);
      const b = await createDb(cluster, 's4_runner', REFERENCE);
      const pa = await prismaDeploy(fx, cluster.url(a));
      const pb = await runnerDeploy(fx, cluster.url(b));
      const ok = expectOutcome('prisma', pa, (o) => o.ok, notes) && expectOutcome('runner', pb, (o) => o.ok, notes);
      return ok && (await compareDbs(cluster, a, b, fx, notes));
    });

    // 5. A migration changed after it was applied.
    await scenario(5, 'modified checksum (deliberately stricter than Prisma) and CRLF tolerance', async (notes) => {
      const last = ALL[ALL.length - 1] as string;
      const edited = fixture(cluster, ALL, { edit: { [last]: (s) => `${s}\n-- edited after it was applied\n` } });
      const a = await createDb(cluster, 's5_prisma', REFERENCE);
      const b = await createDb(cluster, 's5_runner', REFERENCE);
      const pa = await prismaDeploy(edited, cluster.url(a));
      const pb = await runnerDeploy(edited, cluster.url(b));
      notes.push(`prisma: ${pa.kind} — Prisma's deploy does not compare checksums of applied migrations (apply_migrations.rs)`);
      const refused = expectOutcome('runner', pb, (o) => o.kind === 'refused' && o.detail.includes(`modified:${last}`), notes);
      const statusA = await status(edited, cluster.url(a));
      notes.push(`prisma migrate status on it: ${/modified|changed/i.test(statusA) ? 'reports the change' : 'does not report it'} (${statusA.split('\n').slice(-1)[0]})`);
      const unchanged = await compareDbs(cluster, a, b, null, notes);
      // Line endings: Prisma accepts CRLF for an LF checksum; so must the runner.
      const crlf = fixture(cluster, ALL, { edit: { [last]: (s) => s.replace(/\n/g, '\r\n') } });
      const ca = await prismaDeploy(crlf, cluster.url(a));
      const cb = await runnerDeploy(crlf, cluster.url(b));
      const crlfOk = expectOutcome('CRLF prisma', ca, (o) => o.ok, notes) && expectOutcome('CRLF runner', cb, (o) => o.ok, notes);
      return pa.ok && refused && unchanged && crlfOk;
    });

    // 6. Unknown ledger row; directory without migration.sql.
    await scenario(6, 'unknown ledger entry and missing migration.sql (deliberately stricter than Prisma)', async (notes) => {
      const last = ALL[ALL.length - 1] as string;
      const secondLast = ALL[ALL.length - 2] as string;
      const withoutLast = fixture(cluster, ALL.slice(0, -1));
      const a = await createDb(cluster, 's6_prisma', REFERENCE);
      const b = await createDb(cluster, 's6_runner', REFERENCE);
      const pa = await prismaDeploy(withoutLast, cluster.url(a));
      notes.push(`unknown — prisma: ${pa.kind} (it ignores ledger rows the folder does not name)`);
      const r1 = expectOutcome('unknown — runner', await runnerDeploy(withoutLast, cluster.url(b)), (o) => o.kind === 'refused' && o.detail.includes(`unknown:${last}`), notes);
      const same1 = await compareDbs(cluster, a, b, null, notes);
      // Two pending, the first without its file.
      const c = await createDb(cluster, 's6_missing_prisma');
      const d = await createDb(cluster, 's6_missing_runner');
      const upTo = fixture(cluster, ALL.slice(0, -2));
      await prismaDeploy(upTo, cluster.url(c));
      await prismaDeploy(upTo, cluster.url(d));
      const holed = fixture(cluster, ALL, { withoutSql: [secondLast] });
      const pc = await prismaDeploy(holed, cluster.url(c));
      notes.push(`missing — prisma: ${pc.kind} (${pc.detail.slice(0, 200)})`);
      const r2 = expectOutcome('missing — runner', await runnerDeploy(holed, cluster.url(d)), (o) => o.kind === 'refused' && o.detail.includes(`missing:${secondLast}`), notes);
      const same2 = await compareDbs(cluster, c, d, null, notes);
      if (!same2) notes.push('(a difference here means Prisma applied or recorded something before failing on the missing file)');
      return pa.ok && r1 && same1 && !pc.ok && r2 && same2;
    });

    // 7, 8, 9. A SQL failure, a killed process, and the retry after each. Acceptance is the app's runner alone:
    // no partial change, a refusal until the person resolves the ledger, then the migration applies. The Prisma 7 CLI
    // behaves differently here (it keeps the statements before the error); that is recorded in the characterization
    // below, and is not what the app runs.
    const failing = (body: string) => ({
      name: '29990102000000_drill_fails',
      sql: `CREATE TABLE "drill_partial" ("id" INTEGER);\nINSERT INTO "drill_partial" VALUES (1);\n${body}\nCREATE TABLE "drill_after" ("id" INTEGER);\n`,
    });
    const fxFail = fixture(cluster, ALL, { extra: [failing('SELECT 1 / 0;')] });
    const fxFixed = fixture(cluster, ALL, { extra: [failing('SELECT 1 / 1;')] });
    const hasTable = (db: string, table: string) => withClient(cluster.url(db), async (c) => (await c.query(`SELECT to_regclass($1) AS t`, [`public.${table}`])).rows[0]?.t !== null);
    await scenario(7, 'SQL failure in the middle of a migration: the runner leaves no statement of it', async (notes) => {
      const b = await createDb(cluster, 's7_runner', REFERENCE);
      const got = await runnerDeploy(fxFail, cluster.url(b));
      notes.push(`runner: ${got.kind} (${got.detail})`);
      const partial = await hasTable(b, 'drill_partial');
      const ledger = await withClient(cluster.url(b), async (c) => (await c.query(`SELECT finished_at, logs FROM _prisma_migrations WHERE migration_name = '29990102000000_drill_fails'`)).rows[0]);
      notes.push(`statements before the error: ${partial ? 'KEPT (bad)' : 'none kept'}; ledger: finished=${ledger?.finished_at !== null}, code 22012 recorded=${/22012/.test(ledger?.logs ?? '')}`);
      return got.kind === 'failed' && got.detail.endsWith('22012') && !partial && ledger?.finished_at === null && /22012/.test(ledger?.logs ?? '');
    });

    await scenario(8, 'process killed in the middle of a migration: no partial change, then the retry', async (notes) => {
      const slow = (seconds: number) => ({
        name: '29990103000000_drill_slow',
        sql: `CREATE TABLE "drill_slow_a" ("id" INTEGER);\nSELECT pg_sleep(${seconds});\nCREATE TABLE "drill_slow_b" ("id" INTEGER);\n`,
      });
      const fxSlow = fixture(cluster, ALL, { extra: [slow(120)] });
      const fxQuick = fixture(cluster, ALL, { extra: [slow(0)] });
      const b = await createDb(cluster, 's8_runner', REFERENCE);
      const child = spawnRunner(fxSlow, cluster.url(b), true);
      const done = finished(child);
      await waitFor(
        () => withClient(cluster.url('postgres'), async (c) => (await c.query(`SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND query LIKE '%pg_sleep(120)%'`, [b])).rowCount! > 0),
        `the migration to start on ${b}`,
      );
      killGroup(child);
      const r = await done;
      // PostgreSQL notices a vanished client only when it next writes; end the orphaned statement now.
      await withClient(cluster.url('postgres'), (c) => c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [b]));
      await waitFor(() => withClient(cluster.url('postgres'), async (c) => (await c.query(`SELECT 1 FROM pg_stat_activity WHERE datname = $1`, [b])).rowCount === 0), `no session on ${b}`);
      notes.push(`killed: runner ${r.signal ?? r.code}`);
      const partial = await hasTable(b, 'drill_slow_a');
      const row = await withClient(cluster.url(b), async (c) => (await c.query(`SELECT finished_at, logs FROM _prisma_migrations WHERE migration_name = '29990103000000_drill_slow'`)).rows[0]);
      notes.push(`after the kill: statement before the sleep ${partial ? 'KEPT (bad)' : 'none kept'}; ledger finished_at=${row?.finished_at}`);
      const retry = await runnerDeploy(fxQuick, cluster.url(b));
      notes.push(`retry before resolve: ${retry.kind} (${retry.detail})`);
      const resolved = await prisma(['migrate', 'resolve', '--rolled-back', '29990103000000_drill_slow'], fxQuick, cluster.url(b));
      notes.push(`resolve by hand (the manual Prisma CLI): exit ${resolved.code}`);
      const after = await runnerDeploy(fxQuick, cluster.url(b));
      notes.push(`after resolve: ${after.kind}`);
      return !partial && row?.finished_at === null && retry.kind === 'refused' && retry.detail.includes('failed:29990103000000_drill_slow') && resolved.code === 0 && after.ok;
    });

    await scenario(9, 'retry after a failure: refused until resolved, then applied', async (notes) => {
      const b = await createDb(cluster, 's9_runner', REFERENCE);
      const first = await runnerDeploy(fxFail, cluster.url(b));
      notes.push(`first run: ${first.kind}`);
      const refused = await runnerDeploy(fxFail, cluster.url(b));
      notes.push(`retry before resolve: ${refused.kind} (${refused.detail})`);
      const resolved = await prisma(['migrate', 'resolve', '--rolled-back', '29990102000000_drill_fails'], fxFail, cluster.url(b));
      notes.push(`resolve by hand: exit ${resolved.code}`);
      const fixed = await runnerDeploy(fxFixed, cluster.url(b));
      notes.push(`after resolve, with the corrected file: ${fixed.kind}`);
      const st = await status(fxFixed, cluster.url(b));
      notes.push(`status: ${st.split('\\n').slice(-1)[0]}`);
      return first.kind === 'failed' && refused.kind === 'refused' && resolved.code === 0 && fixed.ok && /up to date/i.test(st);
    });

    // 10. Two starts at once on a fresh database. Acceptance: the runner's two processes serialize and time out cleanly.
    const race = async (db: string, starters: (() => ChildProcess)[], parse: ((r: { code: number | null; out: string }) => Outcome)[], notes: string[]) => {
      const children = starters.map((s) => s());
      const outcomes = (await Promise.all(children.map(finished))).map((r, i) => parse[i]!(r));
      outcomes.forEach((o, i) => notes.push(`process ${i + 1}: ${o.kind}${o.ok ? `, applied ${o.applied}` : ` (${o.detail.slice(0, 160)})`}`));
      const dup = await withClient(cluster.url(db), async (c) => (await c.query(`SELECT migration_name FROM _prisma_migrations GROUP BY migration_name HAVING count(*) > 1`)).rowCount);
      notes.push(`duplicate ledger rows: ${dup}`);
      const allowed = outcomes.every((o) => o.ok || o.kind === 'lock-timeout' || o.kind.includes('P1002'));
      // The lock serializes them: one process applies everything, the other finds nothing left (or times out).
      const counts = outcomes.filter((o) => o.ok).map((o) => o.applied ?? -1).sort((x, y) => y - x);
      const serialized = counts[0] === ALL.length && counts.slice(1).every((n) => n === 0);
      notes.push(`serialized by the lock: ${serialized ? 'yes' : `NO (${counts.join(', ')})`}`);
      return { outcomes, fine: allowed && serialized && dup === 0 };
    };
    await scenario(10, 'two starts of the app at once, and the lock timeout while another session holds it', async (notes) => {
      const r = await createDb(cluster, 's10_runners');
      const runners = await race(r, [() => spawnRunner(fxAll, cluster.url(r)), () => spawnRunner(fxAll, cluster.url(r))], [runnerChildOutcome, runnerChildOutcome], notes);
      const sameR = await compareDbs(cluster, REFERENCE, r, fxAll, notes);
      // The 10-second lock timeout: another session holds key 72707369 for longer.
      const held = await createDb(cluster, 's10_lock_held');
      const holder = new Client({ connectionString: cluster.url(held) });
      await holder.connect();
      let timeouts = false;
      try {
        await holder.query('SELECT pg_advisory_lock(72707369)');
        const lr = await runnerDeploy(fxAll, cluster.url(held));
        timeouts = expectOutcome('lock held elsewhere — runner', lr, (o) => o.kind === 'lock-timeout', notes);
        const ledgerTable = await withClient(cluster.url(held), async (c) => (await c.query(`SELECT to_regclass('public._prisma_migrations') AS t`)).rows[0]?.t);
        notes.push(`after the runner timed out, a ledger exists: ${ledgerTable ? 'yes' : 'no'}`);
        timeouts &&= !ledgerTable;
      } finally {
        await holder.end();
      }
      return runners.fine && sameR && timeouts;
    });

    await scenario(11, 'runner and Prisma at once on the same database', async (notes) => {
      const db = await createDb(cluster, 's11_mixed');
      const mixed = await race(db, [() => spawnRunner(fxAll, cluster.url(db)), () => spawnPrisma(['migrate', 'deploy'], fxAll, cluster.url(db))], [runnerChildOutcome, prismaOutcome], notes);
      return mixed.fine && (await compareDbs(cluster, REFERENCE, db, fxAll, notes));
    });

    // 12. Prisma, then the runner, then Prisma again.
    await scenario(12, 'Prisma → runner → Prisma on one database', async (notes) => {
      const db = await createDb(cluster, 's12_handover');
      const third = Math.floor(ALL.length / 3);
      const ok =
        expectOutcome('prisma first third', await prismaDeploy(fixture(cluster, ALL.slice(0, third)), cluster.url(db)), (o) => o.ok, notes) &&
        expectOutcome('runner second third', await runnerDeploy(fixture(cluster, ALL.slice(0, 2 * third)), cluster.url(db)), (o) => o.ok, notes) &&
        expectOutcome('prisma the rest', await prismaDeploy(fxAll, cluster.url(db)), (o) => o.ok, notes) &&
        expectOutcome('runner afterwards', await runnerDeploy(fxAll, cluster.url(db)), (o) => o.ok && o.detail.startsWith('0 applied'), notes);
      const st = await status(fxAll, cluster.url(db));
      notes.push(`status: ${st.split('\n').slice(-1)[0]}`);
      return ok && /up to date/i.test(st) && (await compareDbs(cluster, REFERENCE, db, fxAll, notes));
    });
    // Characterization, NOT acceptance (ADR 1071): what the Prisma 7 CLI does with a failing or a retried migration. The
    // app never runs the CLI at a start; these lines record why scenarios 7 and 9 are judged on the runner alone.
    characterization.push(await characterizePrisma(cluster));
  } finally {
    // 13. Cleanup.
    await scenario(13, 'cleanup of every temporary database, the cluster and its folder', async (notes) => {
      for (const db of [...databases]) await dropDb(cluster, db);
      const left = await withClient(cluster.url('postgres'), async (c) => (await c.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname NOT IN ('postgres', 'template0', 'template1')`)).rows.map((r) => r.datname));
      notes.push(`databases left: ${left.length ? left.join(', ') : 'none'}`);
      execFileSync(cluster.pgCtl, pgCtlStopArgs(cluster.pgdata), { stdio: 'ignore' });
      let alive = false;
      if (postmaster) {
        try {
          process.kill(postmaster, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      notes.push(`postmaster ${postmaster}: ${alive ? 'STILL RUNNING' : 'stopped'}`);
      rmSync(cluster.root, { recursive: true, force: true });
      const gone = !existsSync(cluster.root);
      notes.push(`temporary folder: ${gone ? 'removed' : 'STILL THERE'}`);
      return left.length === 0 && !alive && gone;
    });
  }

  const failed = results.filter((r) => !r.pass);
  process.stdout.write(`\n${results.length - failed.length}/${results.length} scenarios passed${failed.length ? `; failed: ${failed.map((f) => f.id).join(', ')}` : ''}\n`);
  if (reportPath) writeFileSync(reportPath, `${JSON.stringify({ pgDump: PG_DUMP, migrations: ALL.length, results: [...results].sort((x, y) => x.id - y.id), characterization }, null, 2)}\n`);
  return failed.length === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
  },
);
