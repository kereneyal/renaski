import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseVersion, prerequisiteDecision, versionAtLeast } from './win-prereq';

const ROOT = path.resolve(__dirname, '..', '..');
const MIN = '14.52.37025.0';

test('a missing runtime needs the prerequisite; a silent install refuses instead of running Microsoft installer', () => {
  assert.deepEqual(prerequisiteDecision(null, MIN, false), { action: 'install' });
  const silent = prerequisiteDecision(null, MIN, true);
  assert.equal(silent.action, 'refuse');
  assert.match((silent as { reason: string }).reason, /14\.52\.37025\.0 or newer/);
});

test('a runtime below the minimum needs the prerequisite, including older builds of the same major version', () => {
  for (const v of ['14.52.37024.0', '14.51.99999.9', '14.0.24215.1', '13.9.0.0']) {
    assert.deepEqual(prerequisiteDecision(v, MIN, false), { action: 'install' }, v);
  }
  assert.equal(prerequisiteDecision('14.52.37024.0', MIN, true).action, 'refuse');
});

test('exactly the minimum is skipped', () => {
  assert.deepEqual(prerequisiteDecision('14.52.37025.0', MIN, false), { action: 'skip' });
  assert.deepEqual(prerequisiteDecision('14.52.37025.0', MIN, true), { action: 'skip' });
});

test('a newer runtime is skipped, compared part by part, not as text', () => {
  for (const v of ['14.52.37025.1', '14.52.37026.0', '14.53.0.0', '15.0.0.0', '14.100.1.0']) {
    assert.deepEqual(prerequisiteDecision(v, MIN, false), { action: 'skip' }, v);
  }
  assert.equal(versionAtLeast('14.100.1.0', MIN), true, 'text order would say 14.100 < 14.52');
});

test('an unreadable installed version refuses rather than guessing', () => {
  assert.equal(prerequisiteDecision('not a version', MIN, false).action, 'refuse');
  assert.equal(parseVersion('14.52.37025'), null, 'three parts are not a runtime version');
});

test('the NSIS installer carries the same minimum as the record', () => {
  const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'third-party/windows/record.json'), 'utf8'));
  const minimum: string = record.msvcRuntime.source.version;
  assert.equal(minimum, MIN);
  const nsis = fs.readFileSync(path.join(ROOT, 'desktop/nsis/installer.nsh'), 'utf8');
  const [major, minor, bld, rbld] = parseVersion(minimum)!;
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_MAJOR\\s+${major}\\b`));
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_MINOR\\s+${minor}\\b`));
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_BLD\\s+${bld}\\b`));
  assert.match(nsis, new RegExp(`RENASKI_PREREQ_MIN_RBLD\\s+${rbld}\\b`));
  assert.match(nsis, /SetRegView 64/, 'the 32-bit installer reads the 64-bit registry view');
  assert.match(nsis, /Wow6432Node\)[\s\S]*?ReadRegDWORD \$R0 HKLM "\$\{RENASKI_PREREQ_KEY\}" "Major"/, 'and, where the 64-bit view has no key, the 32-bit one Microsoft documents');
  assert.match(nsis, /SOFTWARE\\Microsoft\\VisualStudio\\14\.0\\VC\\Runtimes\\x64/);
  assert.match(nsis, /\$\{Silent\}[\s\S]*SetErrorLevel 3[\s\S]*Quit/, 'silent setup refuses without running Microsoft installer');
});
