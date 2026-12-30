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

test('a process counts when its own program file lies under the install folder, its 8.3 name or the Postgres junction (case ignored)', () => {
  assert.match(script, /@\(\$\$env:RENASKI_INSTALL_DIR, \$\$env:RENASKI_INSTALL_DIR_SHORT\) \| Where-Object \{ \$\$_ \} \| ForEach-Object \{ \$\$_\.TrimEnd\('\\'\) \+ '\\' \}/);
  assert.match(script, /Join-Path \$\$env:ProgramData \('Renaski-' \+ \[Security\.Principal\.WindowsIdentity\]::GetCurrent\(\)\.User\.Value \+ '\\pkg'\)\) \+ '\\'/);
  assert.match(script, /\$\$f\.StartsWith\(\$\$_, \[StringComparison\]::OrdinalIgnoreCase\)/);
  // No root at all is no answer, never "nothing runs".
  assert.match(script, /if \(\$\$r\.Count -eq 0\) \{ exit 2 \}/);
  // The short name is asked of Windows only for a folder that exists, and both go over in the environment.
  assert.match(probe, /\$\{If\} \$\{FileExists\} "\$INSTDIR\\\*\.\*"\s+GetFullPathName \/SHORT \$R7 "\$INSTDIR"/);
  assert.match(probe, /SetEnvironmentVariable\(t "RENASKI_INSTALL_DIR_SHORT", t "\$R7"\)/);
  // The per-process path is read on its own, the pipeline object kept apart from the catch block's error.
  assert.match(script, /\$\$o = \$\$_; \$\$f = \$\$null; try \{ \$\$f = \$\$o\.Path \} catch \{ \}/);
});

test('#314: on 64-bit Windows the check runs 64-bit PowerShell, and a 32-bit one never answers "nothing runs"', () => {
  // Setup is 32-bit: $SYSDIR's PowerShell is redirected to SysWOW64, whose Get-Process cannot read a 64-bit path.
  assert.match(probe, /StrCpy \$R6 "\$PowerShellPath"\s+\$\{If\} \$\{RunningX64\}\s+\$\{AndIf\} \$\{FileExists\} "\$WINDIR\\Sysnative\\WindowsPowerShell\\v1\.0\\powershell\.exe"\s+StrCpy \$R6 "\$WINDIR\\Sysnative\\WindowsPowerShell\\v1\.0\\powershell\.exe"/);
  assert.match(probe, /nsExec::ExecToStack `"\$R6" -NoProfile/);
  assert.match(script, /^try \{ if \(\[Environment\]::Is64BitOperatingSystem -and -not \[Environment\]::Is64BitProcess\) \{ exit 2 \};/);
  assert.match(code, /^!include x64\.nsh$/m);
});

test('#314: a Renaski or Postgres of this session whose path cannot be read counts as running (fail closed)', () => {
  assert.match(script, /elseif \(\$\$o\.SessionId -eq \$\$s -and \(\$\$n -eq 'Renaski' -or \$\$n -eq 'postgres'\)\) \{ \$\$o \}/);
  assert.match(script, /\$\$s = \[Diagnostics\.Process\]::GetCurrentProcess\(\)\.SessionId/);
  // A service of another session (a PostgreSQL installed for the whole machine) is not ours and never blocks.
  assert.doesNotMatch(script, /elseif \(\(\$\$n -eq 'Renaski'/);
  assert.match(script, /if \(-not \$\$w\) \{ \$\$w = 'path not readable' \}/);
});

test('a process that is not Renaski, or is an installer or uninstaller, never blocks', () => {
  assert.match(script, /\$\$n -notlike 'Uninstall\*'/);
  assert.match(script, /\$\$n -notlike '\*Setup\*'/);
  assert.match(script, /\$\$n -ne 'old-uninstaller'/);
  assert.doesNotMatch(script, /Get-CimInstance|Win32_Process/);
});

test('exit 0 names the blocking processes and their path, exit 1 means none, exit 2 means the check itself failed', () => {
  assert.match(script, /if \(\$\$p\.Count -gt 0\) \{/);
  assert.match(script, /\+ ' \(' \+ \$\$w \+ '\)'\); exit 0 \} else \{ exit 1 \}/);
  assert.match(script, /\} catch \{ exit 2 \}$/);
  assert.match(probe, /Pop \$R0\s+Pop \$R3/);
});

test('the check never ends a process, and waits only for a process it found from the install folder', () => {
  assert.doesNotMatch(probe + check, /taskkill|Stop-Process|KillProcess|TerminateProcess|CloseProcess/i);
  assert.match(check, /\$\{If\} \$R0 == 0/);
  assert.match(check, /\$\{If\} \$R0 == 1\s+\$\{ExitDo\}/);
});
