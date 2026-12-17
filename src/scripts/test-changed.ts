// `npm run test:changed [-- --base <ref>] [--list]`: both type checks, always,
// then the tests the change can affect (src/test-select.ts), or the whole suite
// when a change cannot be placed. The change is what is not committed; when
// nothing is, the last commit; with --base, everything since the merge base.
// It never reports success without having checked something.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from '../app-root';
import { affectedTests, changeRange } from '../test-select';

const git = (...args: string[]): string[] => execFileSync('git', ['-C', APP_ROOT, ...args, '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const node = (cwd: string, ...args: string[]): number => spawnSync(process.execPath, args, { cwd, stdio: 'inherit' }).status ?? 1;
const say = (line: string): void => void process.stdout.write(`${line}\n`);

function hasParent(): boolean {
  return spawnSync('git', ['-C', APP_ROOT, 'rev-parse', '--verify', '--quiet', 'HEAD~1'], { stdio: 'ignore' }).status === 0;
}

function main(): number {
  const uncommitted = git('status', '--porcelain=v1', '--untracked-files=normal').length > 0;
  const range = changeRange(process.argv.slice(2), { uncommitted, headHasParent: hasParent() });
  if (!range.ok) {
    process.stderr.write(`test:changed: ${range.reason}\n`);
    return 2;
  }
  const base = range.base === 'HEAD' || range.base === 'HEAD~1' ? range.base : execFileSync('git', ['-C', APP_ROOT, 'merge-base', range.base, 'HEAD'], { encoding: 'utf8' }).trim();
  const changed = [...new Set([...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')])];
  const sources = new Map<string, string>();
  for (const f of [...git('ls-files', 'src', 'desktop/src'), ...changed]) {
    const file = path.join(APP_ROOT, f);
    if (/\.tsx?$/.test(f) && fs.existsSync(file)) sources.set(f, fs.readFileSync(file, 'utf8'));
  }
  const { tests, all, unmapped } = affectedTests(sources, changed);
  say(`${range.label}: ${changed.length} changed file(s)`);
  if (all) say(`the whole suite: no import shows what reads ${unmapped.slice(0, 5).join(', ')}${unmapped.length > 5 ? ` and ${unmapped.length - 5} more` : ''}`);
  else say(`${tests.length} test file(s) can be affected`);
  if (process.argv.includes('--list')) {
    say(tests.join('\n'));
    return 0;
  }
  // Both type checks, whatever changed: a root change can break the desktop build and the other way round.
  const tsc = path.join(APP_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  if (node(APP_ROOT, tsc, '--noEmit') !== 0) return 1;
  if (node(path.join(APP_ROOT, 'desktop'), tsc, '-p', '.', '--noEmit') !== 0) return 1;
  if (tests.length === 0) {
    say('type checks passed; no test can be affected by this change');
    return 0;
  }
  // The same isolation as `npm test` (src/test-isolation.ts).
  return node(APP_ROOT, '--import', 'tsx', '--import', './src/test-isolation-bootstrap.mjs', '--test', ...tests);
}

process.exit(main());
