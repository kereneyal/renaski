import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { APP_ROOT } from './app-root';
import { prismaCliScript, prismaInvocation, runPrismaCli } from './prisma-cli';

// ADR 1064, B1: the Prisma CLI runs on this runtime, without npx, npm or a shell.

test('the invocation is this runtime, the CLI script, the command, and the config and the schema by their full paths', () => {
  const call = prismaInvocation(['migrate', 'deploy'], '/app/Renaski', '/app/node_modules/prisma/build/index.js', '/app');
  assert.equal(call.file, '/app/Renaski');
  assert.deepEqual(call.args, ['/app/node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', path.join('/app', 'prisma.config.ts'), '--schema', path.join('/app', 'prisma', 'schema.prisma')]);
  assert.ok(!call.args.some((a) => /\bnpx?\b/.test(a)));
});

test('the CLI script is the installed prisma package’s own bin', () => {
  const script = prismaCliScript();
  assert.ok(existsSync(script));
  assert.match(script.replace(/\\/g, '/'), /node_modules\/prisma\/build\/index\.js$/);
});

test('init no longer reaches for npx, a shell or the Prisma CLI: every start migrates with the runner (ADR 1071)', () => {
  const init = readFileSync(path.join(APP_ROOT, 'src', 'init.ts'), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
  assert.doesNotMatch(init, /\bnpx\b|execSync|runPrismaCli/);
  assert.match(readFileSync(path.join(APP_ROOT, 'src', 'prisma-cli.ts'), 'utf8'), /PRISMA_CLI_ENV/);
});

test('a real Prisma command runs with no npm on PATH and from another folder', () => {
  const away = mkdtempSync(path.join(tmpdir(), 'renaski-prisma-'));
  const saved = { cwd: process.cwd(), path: process.env.PATH, url: process.env.DATABASE_URL };
  process.chdir(away);
  // Nothing on PATH at all: npx and npm cannot be found, only the runtime this process already is.
  process.env.PATH = '';
  process.env.DATABASE_URL ??= 'postgresql://nobody:nothing@127.0.0.1:1/none';
  try {
    assert.match(runPrismaCli(['validate']), /valid/i);
  } finally {
    process.chdir(saved.cwd);
    process.env.PATH = saved.path;
    if (saved.url === undefined) delete process.env.DATABASE_URL;
    rmSync(away, { recursive: true, force: true });
  }
});

test('desktop mode never runs the Prisma CLI, whatever is installed: no fallback (ADR 1069)', () => {
  const before = process.env.APPLYPACK_DESKTOP;
  process.env.APPLYPACK_DESKTOP = '1';
  try {
    for (const args of [['migrate', 'deploy'], ['db', 'push', '--skip-generate', '--accept-data-loss'], ['migrate', 'status']]) {
      assert.throws(() => runPrismaCli(args), /not run in desktop mode: the desktop app carries no Prisma CLI/);
    }
  } finally {
    if (before === undefined) delete process.env.APPLYPACK_DESKTOP;
    else process.env.APPLYPACK_DESKTOP = before;
  }
});
