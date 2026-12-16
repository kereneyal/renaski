import { test } from 'node:test';
import assert from 'node:assert/strict';
import { architectureProblems, electronInstallEnv, requiredMachO, sliceFor, type ReadFile } from './architecture';

const EXE = 'Contents/MacOS/Renaski';
const FW = 'Contents/Frameworks/Electron Framework.framework/Electron Framework';
const required = [EXE, FW];

/** A packed app whose two required files carry the given slices, and one helper with the same. */
function app(slices: ReadFile['slices'], helper: ReadFile['slices'] = slices): ReadFile[] {
  return [
    { path: EXE, slices },
    { path: FW, slices },
    { path: 'Contents/Frameworks/Renaski Helper.app/Contents/MacOS/Renaski Helper', slices: helper },
    { path: 'Contents/Resources/app/package.json', slices: null },
  ];
}

test('the requested architecture maps to its Mach-O slice', () => {
  assert.equal(sliceFor('arm64'), 'arm64');
  assert.equal(sliceFor('x64'), 'x86_64');
});

test('requested x64 with an arm64-only Electron: refused, the executable and the framework named', () => {
  const problems = architectureProblems(app(['arm64']), 'x64', required);
  assert.ok(problems.some((p) => p.startsWith(EXE) && p.includes('not x86_64')), problems.join('\n'));
  assert.ok(problems.some((p) => p.startsWith(FW)), problems.join('\n'));
});

test('requested arm64 with an x86_64-only build: refused', () => {
  const problems = architectureProblems(app(['x86_64']), 'arm64', required);
  assert.ok(problems.length >= 2);
  assert.ok(problems.every((p) => p.includes('not arm64')), problems.join('\n'));
});

test('requested x64 with a complete x86_64 app: passes', () => {
  assert.deepEqual(architectureProblems(app(['x86_64']), 'x64', required), []);
});

test('requested arm64 with a complete arm64 app: passes', () => {
  assert.deepEqual(architectureProblems(app(['arm64']), 'arm64', required), []);
});

test('a universal file that carries the requested slice passes', () => {
  assert.deepEqual(architectureProblems(app(['arm64', 'x86_64']), 'x64', required), []);
  assert.deepEqual(architectureProblems(app(['arm64', 'x86_64']), 'arm64', required), []);
});

test('a universal file without the requested slice is refused', () => {
  const problems = architectureProblems(app(['arm64', 'other']), 'x64', required);
  assert.ok(problems.length > 0);
});

test('a helper of the wrong CPU is refused even when the executable is right', () => {
  const problems = architectureProblems(app(['x86_64'], ['arm64']), 'x64', required);
  assert.deepEqual(problems, ['Contents/Frameworks/Renaski Helper.app/Contents/MacOS/Renaski Helper carries arm64, not x86_64']);
});

test('an unreadable required Mach-O (not a Mach-O at all) fails closed', () => {
  const files: ReadFile[] = [
    { path: EXE, slices: null },
    { path: FW, slices: ['x86_64'] },
  ];
  const problems = architectureProblems(files, 'x64', required);
  assert.ok(problems.some((p) => p.startsWith(EXE) && p.includes('not a Mach-O')), problems.join('\n'));
});

test('a required file missing from the app is refused', () => {
  const problems = architectureProblems([{ path: FW, slices: ['x86_64'] }], 'x64', required);
  assert.ok(problems.some((p) => p === `${EXE} is missing from the app`), problems.join('\n'));
});

test('non-Mach-O files are never judged by architecture', () => {
  const files = app(['x86_64']);
  files.push({ path: 'node_modules/some/readme.txt', slices: null });
  assert.deepEqual(architectureProblems(files, 'x64', required), []);
});

test('the installer variables name the requested architecture, whatever Node runs it', () => {
  assert.deepEqual(electronInstallEnv('x64'), { npm_config_arch: 'x64', ELECTRON_INSTALL_ARCH: 'x64' });
  assert.deepEqual(electronInstallEnv('arm64'), { npm_config_arch: 'arm64', ELECTRON_INSTALL_ARCH: 'arm64' });
});

test('the required Mach-O files of the app are the executable and the Electron framework', () => {
  assert.deepEqual(requiredMachO('Renaski'), [EXE, FW]);
});
