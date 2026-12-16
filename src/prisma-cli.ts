import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { APP_ROOT } from './app-root';
import { desktopMode } from './local/desktop-mode';
import { PRISMA_CLI_ENV } from './prisma-env';

/*
 * The Prisma CLI run the way Renaski runs everything else: its own `bin`
 * script on this process's runtime, with no shell, no npx and no npm
 * (ADR 1064, B1). An installed desktop app has none of the three on PATH,
 * and under Electron `process.execPath` is the app itself, which the
 * launcher's environment already tells to run as Node. The schema is named
 * outright, so the working directory does not matter.
 */

/** The `prisma` package's own CLI script, found from where the package is installed. */
export function prismaCliScript(resolvePackageJson: (id: string) => string = require.resolve): string {
  const manifest = resolvePackageJson('prisma/package.json');
  const bin = (JSON.parse(readFileSync(manifest, 'utf8')) as { bin?: { prisma?: string } }).bin?.prisma;
  if (!bin) throw new Error('the prisma package names no CLI script');
  return join(dirname(manifest), bin);
}

/** The program and arguments for one Prisma command: this runtime, the CLI script, the command, the config, the schema. Pure. */
export function prismaInvocation(
  args: readonly string[],
  runtime: string,
  cliScript: string,
  appRoot: string,
): { file: string; args: string[] } {
  // Prisma 7 takes the database address and the migrations folder from its config (ADR 1071); named outright, like the schema.
  return { file: runtime, args: [cliScript, ...args, '--config', join(appRoot, 'prisma.config.ts'), '--schema', join(appRoot, 'prisma', 'schema.prisma')] };
}

/**
 * Runs one Prisma command and returns what it printed. Its output is kept
 * back and shown only when it fails: a first start printed a line for each
 * of a hundred migrations, and its own words are the diagnosis.
 */
export function runPrismaCli(args: readonly string[]): string {
  // The desktop app carries no Prisma CLI and never falls back to one: it migrates with its own runner (ADR 1068, 1069).
  if (desktopMode(process.env)) throw new Error(`prisma ${args.join(' ')} is not run in desktop mode: the desktop app carries no Prisma CLI (ADR 1069)`);
  const { file, args: argv } = prismaInvocation(args, process.execPath, prismaCliScript(), APP_ROOT);
  const run = spawnSync(file, argv, {
    cwd: APP_ROOT,
    env: { ...process.env, ...PRISMA_CLI_ENV },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    process.stderr.write(`${run.stdout ?? ''}${run.stderr ?? ''}`);
    throw new Error(`prisma ${args.join(' ')} exited with ${run.status ?? run.signal}`);
  }
  return run.stdout ?? '';
}
