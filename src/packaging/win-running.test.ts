import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/*
 * The installer's check for a running Renaski. PowerShell is not available on the machine that runs these tests,
 * so the rules are checked as written in the script, not by running it.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const code = fs
  .readFileSync(path.join(ROOT, 'desktop', 'nsis', 'installer.nsh'), 'utf8')
  .split('\n')
  .filter((l) => !/^\s*;/.test(l))
  .join('\n');
const probe = /^!macro renaskiProbe\b([\s\S]*?)^!macroend/m.exec(code)![1]!;
const check = /^!macro customCheckAppRunning\b([\s\S]*?)^!macroend/m.exec(code)![1]!;
const script = /-Command "([\s\S]*?)"`/.exec(probe)![1]!;

test('a process counts only when its own program file lies in the install folder (trailing separator, case ignored)', () => {
  assert.match(script, /\$\$d = \$\$env:RENASKI_INSTALL_DIR\.TrimEnd\('\\'\) \+ '\\'/);
  assert.match(script, /\$\$f\.StartsWith\(\$\$d, \[StringComparison\]::OrdinalIgnoreCase\)/);
  // The per-process path is read on its own, so a process we may not read is skipped rather than failing the whole check.
  assert.match(script, /try \{ \$\$f = \$\$_\.Path \} catch \{ \}/);
});

test('a process that is not Renaski, or is an installer or uninstaller, never blocks', () => {
  assert.match(script, /\$\$_\.ProcessName -notlike 'Uninstall\*'/);
  assert.match(script, /\$\$_\.ProcessName -notlike '\*Setup\*'/);
  assert.match(script, /\$\$_\.ProcessName -ne 'old-uninstaller'/);
  assert.doesNotMatch(script, /Get-CimInstance|Win32_Process/);
});

test('exit 0 names the blocking processes and their path, exit 1 means none, exit 2 means the check itself failed', () => {
  assert.match(script, /if \(\$\$p\.Count -gt 0\) \{/);
  assert.match(script, /\+ ' \(' \+ \$\$p\[0\]\.Path \+ '\)'\); exit 0 \} else \{ exit 1 \}/);
  assert.match(script, /\} catch \{ exit 2 \}$/);
  assert.match(probe, /Pop \$R0\s+Pop \$R3/);
});

test('the check never ends a process, and waits only for a process it found from the install folder', () => {
  assert.doesNotMatch(probe + check, /taskkill|Stop-Process|KillProcess|TerminateProcess|CloseProcess/i);
  assert.match(check, /\$\{If\} \$R0 == 0/);
  assert.match(check, /\$\{If\} \$R0 == 1\s+\$\{ExitDo\}/);
});
