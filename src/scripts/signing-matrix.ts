// `npm run signing:matrix -- --app <built Renaski.app> --out <new folder> [--variants a,b] [--arch arm64|x64] [--drill]`
//
// The entitlement test matrix (ADR 1064, P3-M1a): the same built package is
// copied, signed ad hoc with the hardened runtime in each of several ways, and
// started as a real packaged app (the shell drill) to see which entitlement the
// app demonstrably needs and which loads fail without it. Every result is
// recorded with the reason the process gave; nothing is loosened to make a run
// pass. Ad hoc only, local, no network, synthetic data in throwaway folders. The
// package is copied: the original is never touched.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NO_LIBRARY_VALIDATION, allowedFor } from '../signing/policy';
import { verifyApp } from '../signing/run';
import { signApp } from '../signing/sign';

const ROOT = path.resolve(__dirname, '..', '..');

interface Variant {
  describe: string;
  /** What the matrix expects: true = the app starts. A result that differs is a finding, not a failure of the matrix. */
  expectStarts: boolean;
  entitlementsFor: (rel: string) => readonly string[];
}

const isMain = (rel: string): boolean => rel === '' || rel === 'Contents/MacOS/Renaski';
const isHelper = (rel: string): boolean => /^Contents\/Frameworks\/Renaski Helper(?: \((?:Renderer|GPU|Plugin)\))?\.app(?:\/|$)/.test(rel);
const policy = (rel: string): readonly string[] => allowedFor(rel);
const withNoLv = (rel: string): readonly string[] => [...new Set([...policy(rel), NO_LIBRARY_VALIDATION])];

export const VARIANTS: Record<string, Variant> = {
  'lv-on': { describe: 'hardened runtime, the policy entitlements only: library validation ON (what a Developer ID build will be)', expectStarts: false, entitlementsFor: policy },
  scaffold: { describe: 'the policy plus disable-library-validation on every file (the local scaffold)', expectStarts: true, entitlementsFor: withNoLv },
  'scaffold-no-jit': { describe: 'the scaffold, but allow-jit removed from the main program and every helper', expectStarts: false, entitlementsFor: (rel) => (isMain(rel) || isHelper(rel) ? [NO_LIBRARY_VALIDATION] : withNoLv(rel)) },
  'scaffold-main-jit-only': { describe: 'the scaffold, allow-jit on the main program only: helpers carry no allow-jit', expectStarts: false, entitlementsFor: (rel) => (isHelper(rel) ? [NO_LIBRARY_VALIDATION] : withNoLv(rel)) },
  'scaffold-main-and-helpers': { describe: 'library validation off only on the main program and the helpers, kept ON for the Postgres programs', expectStarts: false, entitlementsFor: (rel) => (isMain(rel) || isHelper(rel) ? withNoLv(rel) : policy(rel)) },
  'scaffold-main-only': { describe: 'library validation off only on the main program: helpers keep it on', expectStarts: false, entitlementsFor: (rel) => (isMain(rel) ? withNoLv(rel) : policy(rel)) },
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const appArg = arg('app');
  const outArg = arg('out');
  const app = appArg ? path.resolve(appArg) : undefined;
  const out = outArg ? path.resolve(outArg) : undefined;
  const names = (arg('variants') ?? Object.keys(VARIANTS).join(',')).split(',').filter(Boolean);
  if (!app || !out || process.platform !== 'darwin') {
    process.stderr.write('Usage: npm run signing:matrix -- --app <Renaski.app> --out <new folder> [--variants a,b] [--arch arm64|x64] [--drill] [--keep]\n');
    return 2;
  }
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error('--out must be a new or empty folder');
  fs.mkdirSync(out, { recursive: true });
  const results: Record<string, unknown>[] = [];
  for (const name of names) {
    const variant = VARIANTS[name];
    if (!variant) throw new Error(`no variant ${name}`);
    const copy = path.join(out, name, 'Renaski.app');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    execFileSync('ditto', [app, copy]);
    signApp(copy, { hardened: true, entitlementsFor: variant.entitlementsFor });
    const verdict = verifyApp(copy, { mode: 'adhoc', scaffold: true, arch: (arg('arch') as 'arm64' | 'x64' | undefined) });
    const row: Record<string, unknown> = { variant: name, describe: variant.describe, expectStarts: variant.expectStarts, verifierProblems: verdict.problems };
    if (process.argv.includes('--drill')) {
      const drill = spawnSync('node', [path.join(ROOT, 'desktop', 'scripts', 'shell-drill.mjs')], {
        cwd: path.join(ROOT, 'desktop'),
        env: { ...process.env, RENASKI_DRILL_APP: copy, ...(arg('arch') && { RENASKI_DRILL_ARCH: arg('arch') }) },
        encoding: 'utf8',
        timeout: 20 * 60_000,
      });
      const text = `${drill.stdout}\n${drill.stderr}`;
      fs.writeFileSync(path.join(out, name, 'drill.log'), text);
      row.starts = drill.status === 0;
      row.drillExit = drill.status;
      row.drillTail = text.trim().split('\n').slice(-12);
      row.matchesExpectation = (drill.status === 0) === variant.expectStarts;
    }
    results.push(row);
    process.stdout.write(`${name}: ${JSON.stringify({ starts: row.starts, expected: variant.expectStarts })}\n`);
    if (!process.argv.includes('--keep')) fs.rmSync(path.join(out, name, 'Renaski.app'), { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(out, 'matrix.json'), `${JSON.stringify(results, null, 2)}\n`);
  return 0;
}

process.exit(main());
