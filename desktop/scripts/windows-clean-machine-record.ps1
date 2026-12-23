# Renaski clean-machine record for Windows. READ-ONLY.
#
# Records what a person sees on a clean Windows 11 x64 machine at each stage of the internal-test check
# (docs/windows-clean-machine-check.md). It stops nothing, installs nothing, uninstalls nothing, shows no dialog,
# and reads no user data or secret. The only file it writes is one text report on the Desktop.
#
# Run in Windows PowerShell 5.1, as the normal user (no Administrator needed):
#   powershell -NoProfile -ExecutionPolicy Bypass -File ".\windows-clean-machine-record.ps1" -Stage before-install
#   powershell -NoProfile -ExecutionPolicy Bypass -File ".\windows-clean-machine-record.ps1" -Stage after-install -ExitCode 0
# -Stage: before-install | after-install | after-first-launch | after-exit | after-reinstall | after-uninstall
# -ExitCode: the exit code the installer reported, typed by the person (optional).
#
# Nothing here has been run on Windows yet. It was written for PowerShell 5.1 and checked for syntax on macOS only.

param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('before-install', 'after-install', 'after-first-launch', 'after-exit', 'after-reinstall', 'after-uninstall')]
  [string]$Stage,
  [string]$ExitCode = ''
)

$ErrorActionPreference = 'Continue'
$script:Report = New-Object System.Collections.Generic.List[string]

function Out-Line {
  param([string]$Text)
  $script:Report.Add($Text)
  Write-Host $Text
}

# Hides the Windows user name in any path before it is shown or saved.
function Redact {
  param([string]$Text)
  if ([string]::IsNullOrEmpty($Text)) { return '' }
  return [regex]::Replace($Text, '(?i)(\\Users\\)[^\\\s"]+', '$1<user>')
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Out-Line '=== Renaski clean-machine record (read-only) ==='
Out-Line ('Stage: ' + $Stage + '    Exit code reported by the person: ' + $(if ($ExitCode) { $ExitCode } else { 'not given' }))
Out-Line ('Time: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '    PowerShell ' + $PSVersionTable.PSVersion.ToString())
Out-Line ''

# ---- 1. Windows version and architecture ----------------------------------------------------------------------------
Out-Line '--- 1. Windows ---'
try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
  Out-Line ('Caption: ' + $os.Caption)
  Out-Line ('Version: ' + $os.Version + '    Build: ' + $os.BuildNumber)
  Out-Line ('OS architecture: ' + $os.OSArchitecture)
} catch {
  Out-Line ('Could not read the Windows version: ' + $_.Exception.Message)
}
Out-Line ('Process architecture: ' + $env:PROCESSOR_ARCHITECTURE)
Out-Line ''

# ---- 2. Microsoft Visual C++ runtime (x64) ------------------------------------------------------------------------
Out-Line '--- 2. Microsoft VC++ runtime (x64) ---'
$vcKeys = @(
  'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64'
)
$vcFound = $false
foreach ($key in $vcKeys) {
  if (Test-Path -LiteralPath $key) {
    $item = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    if ($item) {
      $vcFound = $true
      Out-Line ('Registered at: ' + $key)
      Out-Line ('    Installed: ' + $item.Installed + '    Version: ' + $item.Version)
      Out-Line ('    Major.Minor.Bld.Rbld: ' + $item.Major + '.' + $item.Minor + '.' + $item.Bld + '.' + $item.Rbld)
    }
  }
}
if (-not $vcFound) { Out-Line 'No x64 VC++ runtime is registered. The installer must install Microsoft''s runtime.' }
Out-Line ''

# ---- 3. Renaski: install folders, data folder, uninstall entries --------------------------------------------------
Out-Line '--- 3. Renaski folders and registrations ---'
$localAppData = $env:LOCALAPPDATA
$installRoots = @(
  (Join-Path $localAppData 'Programs\Renaski'),
  (Join-Path $localAppData 'Programs\renaski-desktop-dev')
)
foreach ($root in $installRoots) {
  if (Test-Path -LiteralPath $root) {
    $count = @(Get-ChildItem -LiteralPath $root -Force -ErrorAction SilentlyContinue).Count
    Out-Line ('Install folder: ' + (Redact $root) + '  (exists, ' + $count + ' top-level items; names not read)')
  } else {
    Out-Line ('Install folder: ' + (Redact $root) + '  (not found)')
  }
}
$dataRoot = Join-Path $localAppData 'Renaski Desktop'
Out-Line ('Data folder: ' + (Redact $dataRoot) + '  ' + $(if (Test-Path -LiteralPath $dataRoot) { '(exists; contents not read)' } else { '(not found)' }))
$uninstallRoots = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')
$entries = @()
foreach ($root in $uninstallRoots) {
  if (Test-Path -LiteralPath $root) {
    $entries += @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue } | Where-Object { $_.DisplayName -like '*Renaski*' })
  }
}
if ($entries.Count -eq 0) { Out-Line 'Uninstall entry: none' }
foreach ($e in $entries) { Out-Line ('Uninstall entry: ' + $e.DisplayName + '    Version: ' + $e.DisplayVersion) }
Out-Line ''

# ---- 4. Running processes: Renaski, Electron/Node and PostgreSQL only ---------------------------------------------------
Out-Line '--- 4. Processes (Renaski, Electron/Node, PostgreSQL) ---'
$procs = @()
try {
  $all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
  foreach ($p in $all) {
    $name = [string]$p.Name
    $path = [string]$p.ExecutablePath
    $isRenaski = ($path -match 'renaski') -or ($name -match '^Renaski')
    $isRelated = ($name -match '^(electron|node|postgres|pg_ctl|initdb)\.exe$')
    if ($isRenaski -or ($isRelated -and ($path -match 'renaski'))) { $procs += $p }
  }
} catch {
  Out-Line ('Could not list processes: ' + $_.Exception.Message)
}
if ($procs.Count -eq 0) { Out-Line 'None running.' }
foreach ($p in ($procs | Sort-Object ProcessId)) {
  Out-Line ('PID ' + $p.ProcessId + '  parent ' + $p.ParentProcessId + '  ' + $p.Name + '  ' + (Redact ([string]$p.ExecutablePath)))
}
Out-Line ''
Out-Line '=== end of record ==='

# ---- 5. Save to the Desktop (the only file this script writes) ----------------------------------------------------------
$desktop = [Environment]::GetFolderPath('Desktop')
if (-not $desktop) { $desktop = Join-Path $env:USERPROFILE 'Desktop' }
$reportPath = Join-Path $desktop ('renaski-clean-machine-' + $Stage + '-' + $stamp + '.txt')
try {
  $script:Report | Out-File -LiteralPath $reportPath -Encoding utf8
  Write-Host ''
  Write-Host ('Report saved to: ' + $reportPath)
} catch {
  Write-Host ('Could not save the report: ' + $_.Exception.Message)
}
