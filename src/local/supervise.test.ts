import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_ANSWER } from './postgres-setup';
import { MAX_RESTARTS, RESTART_WINDOW_MS, childExecArgv, isLauncherCommand, isLauncherMessage, lockFileText, lockHolder, lockScript, restartDecision } from './supervise';

test('a crash is retried after a delay that grows with each recent crash', () => {
  const now = 1_000_000;
  assert.deepEqual(restartDecision([], now), { restart: true, delayMs: 1_000 });
  assert.deepEqual(restartDecision([now - 5_000], now), { restart: true, delayMs: 2_000 });
  assert.deepEqual(restartDecision([now - 9_000, now - 5_000, now - 1_000], now), { restart: true, delayMs: 8_000 });
});

test('a process that keeps crashing stops the launcher instead of looping', () => {
  const now = 1_000_000;
  const often = Array.from({ length: MAX_RESTARTS }, (_, i) => now - i * 1_000);
  assert.equal(restartDecision(often, now).restart, false);
  // The same number of crashes spread over a long time is not a loop.
  const spread = Array.from({ length: MAX_RESTARTS }, (_, i) => now - RESTART_WINDOW_MS - i * 1_000);
  assert.equal(restartDecision(spread, now).restart, true);
});

test('only the two message shapes the launcher speaks are recognised', () => {
  assert.equal(isLauncherMessage({ type: 'ready' }, 'ready'), true);
  assert.equal(isLauncherMessage({ type: 'ready' }, 'shutdown'), false);
  assert.equal(isLauncherMessage('ready', 'ready'), false);
  assert.equal(isLauncherMessage(null, 'shutdown'), false);
});

test('a lock file names a live launcher only when that PID runs the launcher', () => {
  assert.equal(isLauncherCommand('node /Users/jane/applypack/dist/local/launcher.js'), true);
  assert.equal(isLauncherCommand('"C:\\Program Files\\nodejs\\node.exe" C:\\apps\\applypack\\dist\\local\\launcher.js db'), true);
  assert.equal(isLauncherCommand('/usr/bin/vim notes.txt'), false);
  assert.equal(isLauncherCommand(null), false);
});

// A Windows CI run: `npm run stop` said "Renaski is not running." 15.3 s after it started — the limit on the
// PowerShell look — and left the launcher running.
test('who holds the lock: no answer in time is never read as nobody', () => {
  const launcher = 'node /Users/jane/applypack/dist/local/launcher.js';
  assert.equal(lockHolder(launcher, true), 'launcher');
  // The process is gone, or the number now belongs to something else: what a killed run left.
  assert.equal(lockHolder(null, false), 'nobody');
  assert.equal(lockHolder('/usr/bin/vim notes.txt', true), 'nobody');
  // The look got nothing in time and the process is there: it may well be Renaski.
  assert.equal(lockHolder(NO_ANSWER, true), 'unsure');
  // The look got nothing, and no such process exists: nothing to be unsure about.
  assert.equal(lockHolder(NO_ANSWER, false), 'nobody');
});

test('a child keeps the launcher flags and starts with Web Storage off where its Node has it', () => {
  // Node 26 printed "localStorage is not available" on every start: the docx library looks for it.
  assert.deepEqual(childExecArgv(['--enable-source-maps'], new Set(['--experimental-webstorage'])), ['--enable-source-maps', '--no-experimental-webstorage']);
  // A Node without Web Storage is passed nothing it does not know.
  assert.deepEqual(childExecArgv([], new Set(['--enable-source-maps'])), []);
});

test('ADR 1064 B5: the lock records the launcher script, and that script proves a packaged launcher', () => {
  const script = '/Applications/Renaski.app/Contents/Resources/app/entry/start.js';
  const text = lockFileText(4242, script);
  assert.equal(text, `4242\n${script}\n`);
  assert.equal(lockScript(text), script);
  // A lock from before this release names a PID only, and still reads.
  assert.equal(lockScript('4242\n'), null);
  assert.equal(lockFileText(4242, undefined), '4242\n');

  // The desktop app runs the launcher under its own executable's name, from a path no file-name rule knows.
  const packaged = `/Applications/Renaski.app/Contents/MacOS/Renaski ${script}`;
  assert.equal(isLauncherCommand(packaged), false, 'the old file-name rule alone would not see it');
  assert.equal(isLauncherCommand(packaged, script), true);
  assert.equal(lockHolder(packaged, true, script), 'launcher');
  // Windows reports its own slashes and case; the comparison does not mind.
  assert.equal(isLauncherCommand('"C:\\Program Files\\Renaski\\Renaski.exe" C:\\PROGRAM FILES\\Renaski\\resources\\app\\entry\\start.js', 'C:/Program Files/Renaski/resources/app/entry/start.js'), true);
  // Another process that happens to reuse the PID is not the launcher.
  assert.equal(lockHolder('/usr/bin/vim notes.txt', true, script), 'nobody');
  // npm start keeps working exactly as before, with or without a recorded script.
  assert.equal(lockHolder('node /Users/jane/renaski/dist/local/launcher.js', true, '/Users/jane/renaski/dist/local/launcher.js'), 'launcher');
  assert.equal(lockHolder('node /Users/jane/renaski/dist/local/launcher.js', true), 'launcher');
});
