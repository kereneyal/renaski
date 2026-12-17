import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STALE_MARGIN_MS, StopWatch, windowsExitAction, type StopFiles } from './stop-watch';

const FILE = 'C:\\data\\Renaski Desktop\\stop-requested';

/** A file system of one file, and a record of what was removed. */
function files(mtime: number | null): StopFiles & { set(t: number | null): void; removed: number } {
  let at = mtime;
  const io = {
    removed: 0,
    set: (t: number | null) => void (at = t),
    mtimeMs: (f: string) => (f === FILE ? at : null),
    remove: (f: string) => {
      if (f === FILE && at !== null) {
        at = null;
        io.removed += 1;
      }
    },
  };
  return io;
}

const START = 1_000_000;

test('a stop file from an earlier run is removed when the shell starts, and does not close it', () => {
  const io = files(START - STALE_MARGIN_MS - 1);
  const watch = new StopWatch(FILE, io, START);
  assert.equal(io.removed, 1);
  assert.equal(watch.poll(false), false);
  assert.equal(watch.wasRequested, false);
});

test('a request written for this run closes the shell only when no launcher is left to act on it', () => {
  const io = files(null);
  const watch = new StopWatch(FILE, io, START);
  assert.equal(watch.poll(false), false, 'no file, nothing to do');
  io.set(START + 5_000);
  assert.equal(watch.poll(true), false, 'the launcher acts on it');
  assert.equal(watch.wasRequested, true);
  assert.equal(io.removed, 0, 'left for the launcher');
  assert.equal(watch.poll(false), true);
  assert.equal(io.removed, 1);
});

test('one written just before the shell started still counts (the installer saw it starting)', () => {
  const io = files(START - STALE_MARGIN_MS + 1);
  const watch = new StopWatch(FILE, io, START);
  assert.equal(io.removed, 0);
  assert.equal(watch.poll(false), true);
});

test('an old file that appears later (copied back with the folder) is removed, not obeyed', () => {
  const io = files(null);
  const watch = new StopWatch(FILE, io, START);
  io.set(START - 60_000);
  assert.equal(watch.poll(false), false);
  assert.equal(io.removed, 1);
  assert.equal(watch.wasRequested, false);
});

test('the shell asking for the stop itself counts as a request', () => {
  const watch = new StopWatch(FILE, files(null), START);
  watch.markRequested();
  assert.equal(watch.wasRequested, true);
});

test('a launcher that ended with 0: silent only after a real request; "already running" is said; anything else is a failure', () => {
  assert.equal(windowsExitAction(0, { stopRequested: true, alreadyRunning: false }), 'quit');
  assert.equal(windowsExitAction(0, { stopRequested: false, alreadyRunning: true }), 'already-running');
  assert.equal(windowsExitAction(0, { stopRequested: true, alreadyRunning: true }), 'already-running');
  assert.equal(windowsExitAction(0, { stopRequested: false, alreadyRunning: false }), 'failed');
  for (const code of [1, 2, null]) assert.equal(windowsExitAction(code, { stopRequested: true, alreadyRunning: true }), 'failed');
});

test('the shell and the launcher are wired to these rules, and macOS keeps its own exit path', async () => {
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(__dirname, '..', '..');
  const main = readFileSync(path.join(root, 'desktop', 'src', 'main.ts'), 'utf8');
  assert.match(main, /if \(process\.platform === 'win32'\) \{\s+const action = windowsExitAction\(code, \{ stopRequested: windowsStops\?\.wasRequested \?\? false, alreadyRunning \}\);/);
  assert.doesNotMatch(main, /process\.platform === 'win32' && code === 0\) \{\s+app\.quit\(\)/);
  assert.match(main, /windowsStops = watchWindowsStops\(dataDir/);
  const launcher = readFileSync(path.join(root, 'src', 'local', 'launcher.ts'), 'utf8');
  assert.match(launcher, /if \(process\.platform !== 'win32' \|\| !desktopToken \|\| typeof process\.send !== 'function'\) return false;/);
  assert.match(launcher, /tellWindowsApp\(\{ type: 'already-running' \}, \(\) => process\.exit\(0\)\)/);
  assert.match(launcher, /if \(!stopping\) tellWindowsApp\(\{ type: 'stop-requested' \}\);/);
});

test('macOS starts its launcher as it always did: at once, with the same failure text', async () => {
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const root = path.resolve(__dirname, '..', '..');
  const main = readFileSync(path.join(root, 'desktop', 'src', 'main.ts'), 'utf8');
  const original = execFileSync('git', ['-C', root, 'show', 'ce22d5dbd336467fcf8eb4929df45f6e95560ae1:desktop/src/main.ts'], { encoding: 'utf8' });
  const block = /    try \{\n      startLauncher\(\);\n    \} catch \(err\) \{\n      fail\(`Renaski could not start: \$\{err instanceof Error \? err\.message : 'unknown error'\}\.`\);\n    \}/;
  assert.match(original, block, 'the original start');
  const darwin = main.slice(main.indexOf('} else {\n      // macOS: as it always was'));
  assert.match(darwin.replace(/^      /gm, '    '), block, 'the same start, on macOS');
});
