import assert from 'node:assert/strict';
import fs from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { launcherEnv } from '../desktop-shell/policy';
import { secretStore, useSecretStore } from '../secrets/store';
import { DesktopConfigError, isolationProblems, resolveDesktopConfig, type IsolationContext, type PathProbe } from './desktop-mode';
import { loadEnvironment } from './environment';
import { DESKTOP_PRISMA_MIRROR, PRISMA_ENGINE_OVERRIDES, looksLikePrismaVariable, prismaOverrideProblems } from './prisma-overrides';

// The Prisma engine overrides a desktop process refuses (vulnerability review 2026-12-02). Paths are made up; nothing real is read.

const CANARY = '/tmp/renaski-canary-engine-PRISMA-VALUE.dylib';
const HOME = '/Users/synthetic-tester';
/** A file system that fails the test if it is asked anything: a refusal must come before any folder is looked at. */
const untouchable: PathProbe = {
  realpath: () => assert.fail('the file system was asked for a real path'),
  lstat: () => assert.fail('the file system was asked about a path'),
};
const MAC: IsolationContext = { platform: 'darwin', home: HOME, underLauncher: false, probe: untouchable };
const prod = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'production', ...extra });

const sandbox = mkdtempSync(path.join(tmpdir(), 'renaski-prisma-ovr-'));
after(() => rmSync(sandbox, { recursive: true, force: true }));

test('every engine override Prisma reads is refused in desktop mode, by name, before any folder is looked at, and never with its value', () => {
  assert.ok(Object.keys(PRISMA_ENGINE_OVERRIDES).length >= 20);
  for (const name of ['PRISMA_QUERY_ENGINE_LIBRARY', 'PRISMA_QUERY_ENGINE_BINARY', 'PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_MIGRATION_ENGINE_BINARY', 'PRISMA_INTROSPECTION_ENGINE_BINARY', 'PRISMA_FMT_BINARY', 'PRISMA_BINARIES_MIRROR', 'PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING', 'PRISMA_CLIENT_ENGINE_TYPE', 'PRISMA_SCHEMA']) {
    assert.ok(name in PRISMA_ENGINE_OVERRIDES, name);
  }
  for (const name of Object.keys(PRISMA_ENGINE_OVERRIDES)) {
    const env = prod({ [name]: CANARY });
    const problems = isolationProblems(env, MAC);
    assert.equal(problems.length, 1, `${name}: ${JSON.stringify(problems)}`);
    assert.match(problems[0]!, new RegExp(`^${name} is set; a desktop process runs only the Prisma engines and schema it ships`));
    assert.ok(!problems[0]!.includes(CANARY), `${name}: the value must never be printed`);
    let thrown: unknown;
    try {
      resolveDesktopConfig(env, MAC);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof DesktopConfigError, name);
    assert.ok(!thrown.message.includes(CANARY) && !String(thrown.stack).includes(CANARY), `${name}: the refusal carries no value`);
  }
});

test('a Prisma variable no list names yet is refused too: the rule is the prefix, not the list', () => {
  assert.match(prismaOverrideProblems({ PRISMA_SOME_FUTURE_ENGINE_PATH: CANARY }).join('|'), /^PRISMA_SOME_FUTURE_ENGINE_PATH is set/);
});

test('lower case, mixed case, dashes, dots and full-width letters cannot slip past', () => {
  for (const name of ['prisma_query_engine_library', 'Prisma_Query_Engine_Library', 'PRISMA-QUERY-ENGINE-LIBRARY', 'prisma.schema.engine.binary', 'ＰＲＩＳＭＡ_QUERY_ENGINE_LIBRARY', 'PRISMA__QUERY_ENGINE_LIBRARY', 'prisma']) {
    assert.ok(looksLikePrismaVariable(name), name);
    const problems = isolationProblems(prod({ [name]: CANARY }), MAC);
    assert.equal(problems.length, 1, name);
    assert.ok(!problems[0]!.includes(CANARY), name);
  }
  // A name that only starts with the letters is not Prisma's.
  for (const name of ['PRISMATIC_TOOL', 'MY_PRISMA_ENGINE', 'NOT_PRISMA']) assert.ok(!looksLikePrismaVariable(name), name);
  // A name that could forge a line of the refusal is printed escaped.
  const forged = prismaOverrideProblems({ 'PRISMA_X\n  - all good': '1' })[0]!;
  assert.ok(!forged.includes('\n'), forged);
});

test("the shell's closed mirror is the one Prisma variable a desktop process carries, and only with its own value", () => {
  assert.deepEqual(prismaOverrideProblems({ [DESKTOP_PRISMA_MIRROR.name]: DESKTOP_PRISMA_MIRROR.value }), []);
  assert.match(prismaOverrideProblems({ PRISMA_ENGINES_MIRROR: 'https://mirror.example.invalid' }).join('|'), /PRISMA_ENGINES_MIRROR is set/);
  assert.equal(prismaOverrideProblems({ prisma_engines_mirror: DESKTOP_PRISMA_MIRROR.value }).length, 1, 'only the exact name');
  assert.equal(prismaOverrideProblems({ PRISMA_ENGINES_MIRROR: `${DESKTOP_PRISMA_MIRROR.value}/` }).length, 1, 'only the exact value');
});

test("the environment the shell builds passes, and nothing Prisma-shaped of the developer's rides along", () => {
  const parent: NodeJS.ProcessEnv = {
    HOME,
    PRISMA_QUERY_ENGINE_LIBRARY: CANARY,
    PRISMA_SCHEMA_ENGINE_BINARY: CANARY,
    prisma_query_engine_library: CANARY,
    PRISMA_ENGINES_MIRROR: 'https://mirror.example.invalid',
  };
  const env = launcherEnv({ platform: 'darwin', parent, profile: 'production', dataDir: '/tmp/qa/Renaski Desktop', secretStore: 'file' });
  assert.deepEqual(
    Object.keys(env).filter(looksLikePrismaVariable),
    [DESKTOP_PRISMA_MIRROR.name],
  );
  assert.equal(env.PRISMA_ENGINES_MIRROR, DESKTOP_PRISMA_MIRROR.value);
  assert.deepEqual(prismaOverrideProblems(env), []);
});

test('outside desktop mode the variables keep working: npm start, CI, Docker and the build use them as Prisma documents', () => {
  const ctx: IsolationContext = { platform: 'darwin', home: HOME, underLauncher: false, probe: null };
  for (const name of Object.keys(PRISMA_ENGINE_OVERRIDES)) assert.deepEqual(isolationProblems({ [name]: 'x' }, ctx), [], name);
  // Since Prisma 7 (ADR 1071) the build fetches no engine and generates no client per architecture, so it sets none of them.
  const build = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'desktop-build.ts'), 'utf8');
  assert.doesNotMatch(build, /PRISMA_CLI_BINARY_TARGETS|engines['", ]+scripts['", ]+postinstall/);
});

test('a desktop process with an engine override is refused before the secret store or the data folder is opened', () => {
  const home = path.join(sandbox, 'home');
  const saved = { ...process.env };
  useSecretStore(null);
  Object.assign(process.env, {
    APPLYPACK_DESKTOP: '1',
    APPLYPACK_DESKTOP_PROFILE: 'development',
    APPLYPACK_SECRET_STORE: 'keychain',
    APPLYPACK_DATA_DIR: path.join(home, 'Renaski Desktop Dev'),
    PRISMA_QUERY_ENGINE_LIBRARY: CANARY,
  });
  try {
    assert.throws(() => secretStore(), (e: unknown) => e instanceof DesktopConfigError && /PRISMA_QUERY_ENGINE_LIBRARY/.test(e.message) && !e.message.includes(CANARY));
    assert.throws(
      () => loadEnvironment({ env: process.env, platform: 'darwin', home, underLauncher: false }),
      (e: unknown) => e instanceof DesktopConfigError && !e.message.includes(CANARY),
    );
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    useSecretStore(null);
  }
  assert.ok(!existsSync(home) || readdirSync(home).length === 0, 'nothing was created');
});

test('the schema the app ships binds one PostgreSQL datasource, and no Prisma engine is bound because none ships (ADR 1071)', () => {
  const root = path.resolve(__dirname, '..', '..');
  const schema = fs.readFileSync(path.join(root, 'prisma', 'schema.prisma'), 'utf8');
  const datasources = [...schema.matchAll(/^datasource\s+\w+\s*\{([^}]*)\}/gm)];
  assert.equal(datasources.length, 1);
  assert.match(datasources[0]![1]!, /^\s*provider\s*=\s*"postgresql"\s*$/m);
  assert.ok(!/provider\s*=\s*"(sqlserver|mysql|mongodb|sqlite|cockroachdb)"/.test(schema));
  assert.ok(!/previewFeatures[^\n]*driverAdapters|binaryTargets|engineType/.test(schema), 'no generator option that changes which engine runs');
  // Prisma 7: the client generator with an explicit output, compiled with the app; the adapter does the talking.
  const generators = [...schema.matchAll(/^generator\s+\w+\s*\{([^}]*)\}/gm)];
  assert.equal(generators.length, 1);
  assert.match(generators[0]![1]!, /^\s*provider\s*=\s*"prisma-client"\s*$/m);
  assert.match(generators[0]![1]!, /^\s*output\s*=\s*"\.\.\/src\/generated\/prisma"\s*$/m);
  assert.match(generators[0]![1]!, /^\s*moduleFormat\s*=\s*"cjs"\s*$/m);
  const index = JSON.parse(fs.readFileSync(path.join(root, 'third-party', 'licenses', 'index.json'), 'utf8'));
  assert.equal(index.bindings.prismaEngines, undefined, 'no engine ships, so no record binds one');
  assert.equal(index.components.some((c: { id: string }) => c.id === 'openssl-in-prisma-engines'), false, 'and no OpenSSL inside one');
});
