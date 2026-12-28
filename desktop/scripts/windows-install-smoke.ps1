# Renaski internal installer smoke for a Windows CI runner. INTERNAL TEST ONLY.
#
# Given the folder of the INTERNAL-TEST-ONLY installer artifact, it: checks the installer against SHA256SUMS;
# when the runner lacks the Visual C++ runtime the installer requires, checks that silent setup refuses (exit 3,
# nothing installed) and then installs Microsoft's verified vc_redist.x64.exe on the runner; installs Renaski
# silently for this user; starts Renaski and waits until its launcher says the dashboard runs and the
# dashboard answers on loopback; stops it through the stop file and checks that no process from the install folder
# is left; installs the same version again over it; uninstalls silently and checks that the program is gone and
# the data folder stayed. It prints one result line per stage and exits non-zero at the first failure.
#
# It signs, uploads and publishes nothing, and it never kills a process: a stop that does not happen is a failure.
# A pass here is not Windows acceptance: a runner is not the clean Windows 11 x64 machine of
# docs/windows-clean-machine-check.md.
#
#   pwsh -NoProfile -File desktop/scripts/windows-install-smoke.ps1 -ArtifactDir <folder> -Prerequisite <vc_redist.x64.exe>

param(
  [Parameter(Mandatory = $true)][string]$ArtifactDir,
  # Microsoft's vc_redist.x64.exe, already checked against third-party/windows/record.json by the workflow.
  [Parameter(Mandatory = $true)][string]$Prerequisite,
  [int]$ReadySeconds = 300,
  [int]$StopSeconds = 150
)

$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\Renaski'
$DataDir = Join-Path $env:LOCALAPPDATA 'Renaski Desktop'
$Log = Join-Path $DataDir 'logs\desktop.log'
$StopFile = Join-Path $DataDir 'stop-requested'

function Stage([string]$Name, [string]$Text) { "STAGE $Name : $Text" }
# A defect found on the way that does not stop the lifecycle; the run fails at the end if there is one.
$Findings = New-Object System.Collections.Generic.List[string]
function Finding([string]$Text) { $Findings.Add($Text); "FINDING : $Text" }

# A line the launcher writes only when its start has failed for good: the wait ends at once, not at its limit.
$FatalPattern = 'Could not create the built-in database|cannot set up its database|The built-in database did not start|is missing or unreadable, and the database|does not open: the file was changed'
function FatalLine([string]$LogFile) {
  if (-not (Test-Path -LiteralPath $LogFile)) { return $null }
  $hit = Select-String -LiteralPath $LogFile -Pattern $FatalPattern -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($hit) { return $hit.Line.Trim() }
  return $null
}
function LogTail([string]$LogFile, [string]$Label) {
  if (Test-Path -LiteralPath $LogFile) { Get-Content -LiteralPath $LogFile -Tail 60 | ForEach-Object { $line = $_ -replace '(?i)(\\Users\\)[^\\\s]+', '$1<user>'; "  ${Label}: $line" } }
}

# The x64 Visual C++ runtime Windows has registered, as the installer reads it (src/packaging/win-prereq.ts).
$MinRuntime = [version]'14.52.37025.0'
$RuntimeKey = 'Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64'
function RuntimeVersion {
  $k = Get-ItemProperty -Path $RuntimeKey -ErrorAction SilentlyContinue
  if (-not $k) { return $null }
  return [version]"$($k.Major).$($k.Minor).$($k.Bld).$($k.Rbld)"
}

function FromInstallDir {
  $prefix = $InstallDir.TrimEnd('\') + '\'
  @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $p = $null; try { $p = $_.Path } catch { }
      $p -and $p.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and $_.ProcessName -notlike 'Uninstall*'
    })
}

# Where the installer says it put the app: electron-builder writes InstallLocation under HKCU\Software\<app GUID>
# and an uninstall entry whose UninstallString names the uninstaller in that folder. Else the per-user default.
function InstalledDir {
  $own = Get-ItemProperty -Path 'HKCU:\Software\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.InstallLocation -and $_.ShortcutName -eq 'Renaski' } | Select-Object -First 1
  if ($own) { return $own.InstallLocation.TrimEnd('\') }
  $entry = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Renaski*' -and $_.UninstallString } | Select-Object -First 1
  if ($entry -and $entry.UninstallString -match '^"([^"]+)\\[^\\"]+"') { return $Matches[1] }
  return $InstallDir
}

# What a failed install left, for the log: the registry entries and any Renaski executable under the user's folders.
function InstallFacts {
  'registry (HKCU\Software, entries with an InstallLocation):'
  Get-ItemProperty -Path 'HKCU:\Software\*' -ErrorAction SilentlyContinue | Where-Object { $_.InstallLocation } |
    ForEach-Object { "  $($_.PSChildName): InstallLocation=$($_.InstallLocation) ShortcutName=$($_.ShortcutName)" }
  'uninstall entries (HKCU):'
  Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    ForEach-Object { "  $($_.PSChildName): DisplayName=$($_.DisplayName) UninstallString=$($_.UninstallString)" }
  "$env:LOCALAPPDATA\Programs:"
  Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Programs') -ErrorAction SilentlyContinue | ForEach-Object { "  $($_.Name)" }
  'executables named like Renaski under LOCALAPPDATA (depth 4):'
  Get-ChildItem -Path $env:LOCALAPPDATA -Recurse -Depth 4 -File -Filter '*.exe' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like '*enaski*' } | ForEach-Object { "  $($_.FullName)" }
}

function RunInstaller([string]$Exe, [string]$What) {
  $p = Start-Process -FilePath $Exe -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { InstallFacts; throw "$What exited $($p.ExitCode)" }
  # A setup that hands over to another process returns before the files are there: give it a minute.
  $deadline = (Get-Date).AddSeconds(60)
  do {
    $script:InstallDir = InstalledDir
    if (Test-Path (Join-Path $InstallDir 'Renaski.exe')) { return }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $deadline)
  InstallFacts
  throw "$What exited 0 but $InstallDir\Renaski.exe is missing"
}

# --- 0. the artifact ------------------------------------------------------------------------------------------
# The internal test installer, or the release candidate (Renaski-Setup-<version>-x64.exe), never both.
$found = @(Get-ChildItem -Path $ArtifactDir -File | Where-Object { $_.Name -like 'INTERNAL-TEST-ONLY_*.exe' -or $_.Name -match '^Renaski-Setup-\d+\.\d+\.\d+-x64\.exe$' })
if ($found.Count -ne 1) { throw "expected one installer (INTERNAL-TEST-ONLY_*.exe or Renaski-Setup-<version>-x64.exe) in $ArtifactDir, found $($found.Count)" }
$installer = $found[0]
$sums = Get-Content -Raw (Join-Path $ArtifactDir 'SHA256SUMS')
$hash = (Get-FileHash -Algorithm SHA256 -Path $installer.FullName).Hash.ToLower()
if ($sums -notmatch [regex]::Escape($hash)) { throw "the installer's sha256 $hash is not in SHA256SUMS" }
Stage 'artifact' "$($installer.Name) $($installer.Length) bytes, sha256 $hash matches SHA256SUMS"
if (Test-Path $InstallDir) { throw "$InstallDir exists before the install: not a clean runner" }
if (Test-Path $DataDir) { throw "$DataDir exists before the install: not a clean runner" }

# --- 1. the Microsoft runtime -------------------------------------------------------------------------------
$runtime = RuntimeVersion
if (-not $runtime -or $runtime -lt $MinRuntime) {
  # Silent setup must refuse without the runtime (exit 3) and install nothing: it never runs Microsoft's installer.
  $p = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
  $placed = Test-Path (Join-Path $InstallDir 'Renaski.exe')
  if ($placed) { throw "silent setup installed Renaski without the runtime (exit $($p.ExitCode))" }
  if ($p.ExitCode -eq 3) { Stage 'refused-without-runtime' "runtime $(if ($runtime) { $runtime } else { 'absent' }) < $MinRuntime : silent setup exited 3 and installed nothing" }
  else { Finding "silent setup without the runtime ($(if ($runtime) { $runtime } else { 'absent' })) installed nothing but exited $($p.ExitCode), not 3: a script cannot tell it failed" }
  $p = Start-Process -FilePath $Prerequisite -ArgumentList '/install', '/quiet', '/norestart' -Wait -PassThru
  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "Microsoft's vc_redist.x64.exe exited $($p.ExitCode)" }
  $runtime = RuntimeVersion
  if (-not $runtime -or $runtime -lt $MinRuntime) { throw "the runtime still reads $runtime after vc_redist.x64.exe" }
  Stage 'runtime' "installed Microsoft's verified vc_redist.x64.exe (exit $($p.ExitCode)); runtime now $runtime"
} else {
  # SIMULATED: the runtime is installed, so the version setup reads is lowered for one silent run and put back.
  # This proves setup's decision and its silent refusal; a machine that truly lacks the runtime is the clean
  # Windows 11 check (docs/windows-clean-machine-check.md).
  $bld = (Get-ItemProperty -Path $RuntimeKey).Bld
  try {
    Set-ItemProperty -Path $RuntimeKey -Name Bld -Value 0 -Type DWord
    $p = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
    Start-Sleep -Seconds 5
    if (Test-Path (Join-Path (InstalledDir) 'Renaski.exe')) { throw "silent setup installed Renaski with the runtime read as too old (exit $($p.ExitCode))" }
    if ($p.ExitCode -eq 3) { Stage 'refused-without-runtime' 'SIMULATED (registry Bld lowered): silent setup exited 3 and installed nothing' }
    else { Finding "SIMULATED missing runtime: silent setup installed nothing but exited $($p.ExitCode), not 3" }
  } finally {
    Set-ItemProperty -Path $RuntimeKey -Name Bld -Value $bld -Type DWord
  }
  if ((RuntimeVersion) -ne $runtime) { throw "the runtime registry value was not restored: $(RuntimeVersion)" }
  Stage 'runtime' "runtime $runtime registered (>= $MinRuntime), value restored; setup will skip Microsoft's installer"
}

# --- 2. install -----------------------------------------------------------------------------------------------
RunInstaller $installer.FullName 'the installer'
Stage 'installed' "silent install exited 0; $InstallDir\Renaski.exe present"
if ((Split-Path -Leaf $InstallDir) -ne 'Renaski') { Finding "the install folder is $(Split-Path -Leaf $InstallDir), not Renaski" }

# What the record says the installed files are: the GNU libraries built from source, and the Electron files left out.
$record = Get-Content -Raw (Join-Path $PSScriptRoot '..\..\third-party\windows\record.json') | ConvertFrom-Json
$pgBin = Join-Path $InstallDir 'resources\app\node_modules\@embedded-postgres\windows-x64\native\bin'
foreach ($lib in $record.gnuLibraries.files) {
  $file = Join-Path $pgBin $lib.name
  if (-not (Test-Path $file)) { throw "$($lib.name) is not installed" }
  $sha = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLower()
  if ($sha -ne $lib.sha256) { throw "the installed $($lib.name) is $sha, the record says $($lib.sha256)" }
}
foreach ($o in $record.electron.omit) { if (Test-Path (Join-Path $InstallDir $o.file)) { throw "$($o.file) is installed, though the record leaves it out" } }
$sys = @($record.electron.omit | ForEach-Object { "$($_.file) in System32: $(Test-Path (Join-Path $env:WINDIR ('System32\' + $_.file)))" }) -join '; '
Stage 'files' "the GNU libraries are the recorded builds; left out: $(@($record.electron.omit.file) -join ', ') ($sys)"

# --- 3. first start -------------------------------------------------------------------------------------------
$app = Start-Process -FilePath (Join-Path $InstallDir 'Renaski.exe') -PassThru
$deadline = (Get-Date).AddSeconds($ReadySeconds)
$url = $null
while ((Get-Date) -lt $deadline -and -not $url) {
  Start-Sleep -Seconds 3
  if (Test-Path $Log) {
    $m = Select-String -Path $Log -Pattern 'Renaski is running \S+ (http://127\.0\.0\.1:\d+)' -ErrorAction SilentlyContinue | Select-Object -Last 1
    if ($m) { $url = $m.Matches[0].Groups[1].Value }
  }
  if ($app.HasExited) { throw "Renaski.exe exited ($($app.ExitCode)) before its dashboard ran" }
  $fatal = FatalLine $Log
  if ($fatal) { LogTail $Log 'desktop log'; throw "the start failed: $fatal" }
}
if (-not $url) { throw "the launcher did not report a running dashboard within $ReadySeconds s" }
# The desktop guard refuses a request without the launch token; any HTTP answer proves the dashboard listens.
$status = $null
try { $status = (Invoke-WebRequest -Uri "$url/" -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0 -SkipHttpErrorCheck).StatusCode } catch { throw "the dashboard at $url did not answer: $($_.Exception.Message)" }
$pg = @(FromInstallDir | Where-Object { $_.ProcessName -eq 'postgres' })
if ($pg.Count -eq 0) { throw 'no postgres.exe from the install folder is running' }
Stage 'launched' "dashboard answered HTTP $status at $url; $($pg.Count) postgres.exe from the install folder"
# Which copies the running Postgres loaded: the installed GNU libraries, not another one on the system.
$loaded = @($pg | ForEach-Object { try { $_.Modules } catch { @() } } | Where-Object { $_.ModuleName -match '^lib(iconv-2|intl-9)\.dll$' } | ForEach-Object { $_.FileName } | Sort-Object -Unique)
$foreign = @($loaded | Where-Object { -not $_.StartsWith($pgBin, [StringComparison]::OrdinalIgnoreCase) })
if ($foreign.Count -gt 0) { throw "postgres loaded a GNU library from outside the install: $($foreign -join ', ')" }
if ($loaded.Count -lt 2) { Finding "postgres's loaded modules could not be read for both GNU libraries (read: $($loaded.Count))" } else { Stage 'gnu-libraries' 'postgres loaded libiconv-2.dll and libintl-9.dll from the install folder' }
# The GPU process is the one that would load the shader compiler: every process from the install folder is asked.
$d3d = @(FromInstallDir | ForEach-Object { try { $_.Modules } catch { @() } } | Where-Object { $_.ModuleName -ieq 'd3dcompiler_47.dll' } | ForEach-Object { $_.FileName })
Stage 'd3dcompiler' "Renaski is running without the bundled copy; loaded by its processes: $(if ($d3d.Count) { $d3d -join ', ' } else { 'none so far' })"

# --- 4. stop through the stop file ----------------------------------------------------------------------------
New-Item -ItemType File -Path $StopFile -Force | Out-Null
$deadline = (Get-Date).AddSeconds($StopSeconds)
while ((Get-Date) -lt $deadline -and (FromInstallDir).Count -gt 0) { Start-Sleep -Seconds 2 }
$left = @(FromInstallDir)
if ($left.Count -gt 0) { throw "still running after $StopSeconds s: $((@($left | ForEach-Object { $_.ProcessName }) | Select-Object -Unique) -join ', ')" }
Stage 'stopped' 'no process from the install folder is left'

# --- 4b. a data folder under a Hebrew and accented path ----------------------------------------------------
# The app takes its data folder from LOCALAPPDATA (src/desktop-shell/policy.ts:shellAppDataDir); this start puts it
# under a path with Hebrew letters, a space and an accent, so Postgres, the launcher and the sealed store meet one.
$hebrew = [string]::new([char[]](0x05D1, 0x05D3, 0x05D9, 0x05E7, 0x05D4))
$uniRoot = Join-Path $env:LOCALAPPDATA "Renaski-$hebrew $([char]0x00FC)"
New-Item -ItemType Directory -Path $uniRoot -Force | Out-Null
$uniData = Join-Path $uniRoot 'Renaski Desktop'
$uniLog = Join-Path $uniData 'logs\desktop.log'
$psi = New-Object System.Diagnostics.ProcessStartInfo (Join-Path $InstallDir 'Renaski.exe')
$psi.UseShellExecute = $false
$psi.Environment['LOCALAPPDATA'] = $uniRoot
$uniApp = [System.Diagnostics.Process]::Start($psi)
$deadline = (Get-Date).AddSeconds($ReadySeconds)
$uniUrl = $null
$uniFatal = $null
while ((Get-Date) -lt $deadline -and -not $uniUrl -and -not $uniApp.HasExited -and -not $uniFatal) {
  Start-Sleep -Seconds 3
  $uniFatal = FatalLine $uniLog
  if (Test-Path -LiteralPath $uniLog) {
    $m = Select-String -LiteralPath $uniLog -Pattern 'Renaski is running \S+ (http://127\.0\.0\.1:\d+)' -ErrorAction SilentlyContinue | Select-Object -Last 1
    if ($m) { $uniUrl = $m.Matches[0].Groups[1].Value }
  }
}
if ($uniUrl) {
  $pgUni = @(FromInstallDir | Where-Object { $_.ProcessName -eq 'postgres' })
  if ($pgUni.Count -eq 0) { Finding 'the Unicode-path start reported a dashboard but no postgres.exe runs' }
  elseif (-not (Test-Path -LiteralPath (Join-Path $uniData 'db.json'))) { Finding 'the Unicode-path start made no db.json in its own data folder' }
  else { Stage 'unicode-path' "started with its data folder under a Hebrew and accented path; dashboard at $uniUrl, $($pgUni.Count) postgres.exe" }
} else {
  $why = if ($uniFatal) { "failed: $uniFatal" } else { 'no failure line' }
  Finding "no running dashboard with the data folder under a Hebrew and accented path (exited: $($uniApp.HasExited); $why)"
  LogTail $uniLog 'unicode log' 
}
New-Item -ItemType File -Path (Join-Path $uniData 'stop-requested') -Force | Out-Null
$deadline = (Get-Date).AddSeconds($StopSeconds)
while ((Get-Date) -lt $deadline -and (FromInstallDir).Count -gt 0) { Start-Sleep -Seconds 2 }
$left = @(FromInstallDir)
if ($left.Count -gt 0) { throw "after the Unicode-path start, still running after $StopSeconds s: $((@($left | ForEach-Object { $_.ProcessName }) | Select-Object -Unique) -join ', ')" }
Stage 'unicode-stopped' 'no process from the install folder is left'

# --- 5. reinstall the same version ----------------------------------------------------------------------------
$dbState = Join-Path $DataDir 'db.json'
$before = if (Test-Path $dbState) { (Get-FileHash -Algorithm SHA256 $dbState).Hash } else { $null }
if (-not $before) { throw "$dbState was not made by the first start" }
RunInstaller $installer.FullName 'the reinstall'
if ((Get-FileHash -Algorithm SHA256 $dbState).Hash -ne $before) { throw 'the reinstall changed db.json' }
Stage 'reinstalled' 'silent reinstall exited 0; db.json unchanged'

# --- 6. uninstall ---------------------------------------------------------------------------------------------
$uninstaller = Get-ChildItem -Path $InstallDir -File -Filter 'Uninstall*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if (-not $uninstaller) { throw "no uninstaller in $InstallDir" }
$p = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "the uninstaller exited $($p.ExitCode)" }
# The NSIS uninstaller hands over to a copy of itself; wait for the program to be gone.
$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline -and (Test-Path (Join-Path $InstallDir 'Renaski.exe'))) { Start-Sleep -Seconds 2 }
if (Test-Path (Join-Path $InstallDir 'Renaski.exe')) { throw 'Renaski.exe is still there after the uninstall' }
if (-not (Test-Path $dbState)) { throw 'the uninstall removed the data folder' }
Stage 'uninstalled' 'silent uninstall exited 0; program removed; the data folder stayed'

if ($Findings.Count -gt 0) { throw "lifecycle passed with $($Findings.Count) finding(s): $($Findings -join ' | ')" }
'RESULT: refused without the runtime (simulated), installed, launched, stopped, started on a Unicode data path, reinstalled and uninstalled on a CI runner (internal test only; not Windows acceptance)'
