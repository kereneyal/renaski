// `npm run test:changed [-- --base <ref>] [--list]`: the type checks, then only
// the tests the change can affect (src/test-select.ts). The change is what is
// not committed, and, with --base, every commit since the merge base with it.
// The whole suite is `npm test`: once, before a change is handed over.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from '../app-root';
import { affectedTests } from '../test-select';

const git = (...args: string[]): string[] => execFileSync('git', ['-C', APP_ROOT, ...args, '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const node = (cwd: string, ...args: string[]): number => spawnSync(process.execPath, args, { cwd, stdio: 'inherit' }).status ?? 1;

function main(): number {
  const at = process.argv.indexOf('--base');
  const base = at >= 0 ? execFileSync('git', ['-C', APP_ROOT, 'merge-base', process.argv[at + 1] ?? '', 'HEAD'], { encoding: 'utf8' }).trim() : 'HEAD';
  const changed = [...new Set([...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')])];
  const sources = new Map<string, string>();
  for (const f of [...git('ls-files', 'src', 'desktop/src'), ...changed]) {
    const file = path.join(APP_ROOT, f);
    if (/\.tsx?$/.test(f) && fs.existsSync(file)) sources.set(f, fs.readFileSync(file, 'utf8'));
  }
  const { tests, all } = affectedTests(sources, changed);
  process.stdout.write(`${changed.length} changed file(s), ${all ? 'all' : tests.length} test file(s)\n`);
  if (process.argv.includes('--list')) {
    process.stdout.write(`${tests.join('\n')}\n`);
    return 0;
  }
  if (changed.length === 0) return 0;
  const tsc = path.join(APP_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  if (node(APP_ROOT, tsc, '--noEmit') !== 0) return 1;
  if (changed.some((f) => f.startsWith('desktop/')) && node(path.join(APP_ROOT, 'desktop'), tsc, '-p', '.', '--noEmit') !== 0) return 1;
  if (tests.length === 0) return 0;
  return node(APP_ROOT, '--import', 'tsx', '--test', ...tests);
}

process.exit(main());
