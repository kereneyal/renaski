// `npm run signing:verify -- --app <Renaski.app> [--mode adhoc|release] [--team <TeamID>] [--arch arm64|x64] [--tolerate <name,...>] [--scaffold]`
//
// The signing check of a built package (ADR 1064, P3-M1a), run locally, never
// calling Apple: every native file and every bundle is signed and its
// signature verifies; the hardened runtime is on; the entitlements are exactly
// what src/signing/policy.ts gives each file; every library any native file asks
// for is in the bundle or a system folder; the architectures are the ones the
// build is for; there is no unsigned or unreadable native file; and the signing
// order the plan gives is sound. Exit 0 only when nothing is wrong, 1 when
// something is, 2 when the check could not run. It names paths and rules, never a
// secret. `--mode release` also requires one Developer ID Team ID on every file.
import path from 'node:path';
import { verifyApp } from '../signing/run';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const appArg = arg('app');
  const mode = (arg('mode') ?? 'adhoc') as 'adhoc' | 'release';
  if (!appArg || (mode !== 'adhoc' && mode !== 'release')) {
    process.stderr.write('Usage: npm run signing:verify -- --app <Renaski.app> [--mode adhoc|release] [--team <TeamID>] [--arch arm64|x64] [--tolerate <name,...>] [--scaffold]\n');
    return 2;
  }
  if (process.platform !== 'darwin') {
    process.stderr.write('The signing check runs on macOS (it uses codesign).\n');
    return 2;
  }
  const app = path.resolve(appArg);
  const arch = arg('arch');
  const result = verifyApp(app, { mode, team: arg('team'), scaffold: process.argv.includes('--scaffold'), arch: arch === 'arm64' || arch === 'x64' ? arch : undefined, tolerate: (arg('tolerate') ?? '').split(',').filter(Boolean) });
  const problems = result.problems;
  process.stdout.write(`${result.native} native files, ${result.bundles} bundles, ${result.files} files; mode ${mode}\n`);
  if (problems.length === 0) {
    process.stdout.write('Signing check PASSED: every file is signed and verifies, entitlements match the policy, every dependency is inside the bundle or the system.\n');
    return 0;
  }
  process.stdout.write(`Signing check FAILED: ${problems.length} problem(s)\n`);
  for (const p of problems.slice(0, 40)) process.stdout.write(`  ${p}\n`);
  if (problems.length > 40) process.stdout.write(`  … and ${problems.length - 40} more\n`);
  return 1;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`Signing check NOT PERFORMED: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
