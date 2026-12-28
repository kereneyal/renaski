# Renaski Windows acceptance, guided and recorded. For a person at a clean Windows 11 x64 machine.
#
# It runs the parts of docs/desktop-release/windows-qa-kit.md that a script can check, and stops at
# the parts only a person can judge (a screenshot, the Hebrew interface, a Windows dialog) to ask one
# yes / no question. Every answer and every check goes into one report on the Desktop, with the
# Windows user name hidden. The run passes only if every check passed and every answer was yes.
#
# What it does: checks the installer against SHA256SUMS and the candidate manifest; reads its
# signature; installs Renaski for this user (silently when the runtime is there, else it asks you to
# run setup yourself so Microsoft's installer can ask for UAC); starts it and waits for the dashboard;
# stops it through its stop file; starts it again and checks the data was kept; after a restart of
# Windows (-Stage after-reboot) checks it once more; reinstalls the same version; uninstalls and
# checks that the data folder stayed.
#
# What it never does: kill a process, delete a folder, change the registry, install Microsoft's
# runtime by itself, or read a user file. A stop that does not happen is a failure, not a retry.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\windows-qa-accept.ps1 -ArtifactDir <folder>
#   (restart Windows when it says so, then)
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\windows-qa-accept.ps1 -ArtifactDir <folder> -Stage after-reboot
#
# Windows PowerShell 5.1, as a STANDARD (not administrator) account. Written on macOS and not yet run
# on Windows; the logic of each step is the CI smoke's (windows-install-smoke.ps1), which runs on Windows.

param(
  [Parameter(Mandatory = $true)][string]$ArtifactDir,
  [ValidateSet('install', 'after-reboot')][string]$Stage = 'install',
  [int]$ReadySeconds = 300,
  [int]$StopSeconds = 150
)

$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\Renaski'
$DataDir = Join-Path $env:LOCALAPPDATA 'Renaski Desktop'
$Log = Join-Path $DataDir 'logs\desktop.log'
$StopFile = Join-Path $DataDir 'stop-requested'
$DbState = Join-Path $DataDir 'db.json'
$StateFile = Join-Path ([Environment]::GetFolderPath('Desktop')) 'renaski-qa-state.json'
$ReportFile = Join-Path ([Environment]::GetFolderPath('Desktop')) ('renaski-qa-' + $Stage + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.txt')
$MinRuntime = [version]'14.52.37025.0'
$ReadyPattern = 'Renaski is running \S+ (http://127\.0\.0\.1:\d+)'
$FatalPattern = 'Could not create the built-in database|cannot set up its database|The built-in database did not start|is missing or unreadable, and the database|does not open: the file was changed|cannot open its protected data'

$script:Lines = New-Object System.Collections.Generic.List[string]
$script:Failed = New-Object System.Collections.Generic.List[string]
function Redact([string]$Text) { if ([string]::IsNullOrEmpty($Text)) { return '' }; return [regex]::Replace($Text, '(?i)(\\Users\\)[^\\\s"]+', '$1<user>') }
function Say([string]$Text) { $t = Redact $Text; $script:Lines.Add($t); Write-Host $t }
function Pass([string]$Name, [string]$Text) { Say ("PASS  $Name : $Text") }
function Fail([string]$Name, [string]$Text) { $script:Failed.Add($Name); Say ("FAIL  $Name : $Text") }
function Save {
  $script:Lines | Set-Content -LiteralPath $ReportFile -Encoding UTF8
  Write-Host ''
  Write-Host ('Report saved: ' + (Redact $ReportFile))
}
# A failure that leaves nothing sensible to check after it: record, save, stop.
function Stop-Run([string]$Name, [string]$Text) {
  Fail $Name $Text
  if (Test-Path -LiteralPath $Log) { Get-Content -LiteralPath $Log -Tail 40 | ForEach-Object { Say ('  log: ' + $_) } }
  Say 'Stopped here. Keep this report and logs\desktop.log, and do not repair the machine to make the next run pass.'
  Save
  exit 1
}
# One question for the person. Only y counts as yes.
function Ask([string]$Name, [string]$Question) {
  Write-Host ''
  $a = Read-Host ($Question + ' [y/n]')
  if ($a -match '^(y|yes)$') { Pass $Name ('person answered yes: ' + $Question) }
  else { $note = Read-Host 'What did you see? (one line, it goes into the report)'; Fail $Name ($Question + ' -> no: ' + $note) }
}
function Wait-Enter([string]$Text) { Write-Host ''; Read-Host ($Text + '  Press Enter when done') | Out-Null }

function RuntimeVersion {
  foreach ($k in @('HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64')) {
    $r = Get-ItemProperty -Path $k -ErrorAction SilentlyContinue
    if ($r) { return [version]"$($r.Major).$($r.Minor).$($r.Bld).$($r.Rbld)" }
  }
  return $null
}
function FromInstallDir {
  $prefix = $InstallDir.TrimEnd('\') + '\'
  @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $p = $null; try { $p = $_.Path } catch { }
      $p -and $p.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and $_.ProcessName -notlike 'Uninstall*'
    })
}
function FatalLine {
  if (-not (Test-Path -LiteralPath $Log)) { return $null }
  $hit = Select-String -LiteralPath $Log -Pattern $FatalPattern -ErrorAction SilentlyContinue | Select-Object -Last 1
  if ($hit) { return $hit.Line.Trim() }
  return $null
}
# Starts Renaski and waits for the launcher's "running" line written after this start. Returns the URL.
function Start-Renaski([string]$Name) {
  $already = 0
  if (Test-Path -LiteralPath $Log) { $already = @(Select-String -LiteralPath $Log -Pattern $ReadyPattern -ErrorAction SilentlyContinue).Count }
  $app = Start-Process -FilePath (Join-Path $InstallDir 'Renaski.exe') -PassThru
  $deadline = (Get-Date).AddSeconds($ReadySeconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 3
    if (Test-Path -LiteralPath $Log) {
      $hits = @(Select-String -LiteralPath $Log -Pattern $ReadyPattern -ErrorAction SilentlyContinue)
      if ($hits.Count -gt $already) { $url = $hits[-1].Matches[0].Groups[1].Value; break }
    }
    if ($app.HasExited) { Stop-Run $Name "Renaski.exe exited ($($app.ExitCode)) before its dashboard ran" }
    $f = FatalLine
    if ($f) { Stop-Run $Name "the start failed: $f" }
  }
  if (-not $url) { Stop-Run $Name "no running dashboard within $ReadySeconds s" }
  # The desktop guard refuses a request without the launch token: any HTTP answer proves it listens.
  $status = $null
  try { $status = (Invoke-WebRequest -Uri "$url/" -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0).StatusCode }
  catch { if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode } else { Stop-Run $Name "the dashboard at $url did not answer: $($_.Exception.Message)" } }
  $pg = @(FromInstallDir | Where-Object { $_.ProcessName -eq 'postgres' })
  if ($pg.Count -eq 0) { Stop-Run $Name 'no postgres.exe from the install folder is running' }
  Pass $Name "dashboard answered HTTP $status at $url; $($pg.Count) postgres.exe running from the install folder"
  return $url
}
function Stop-Renaski([string]$Name) {
  New-Item -ItemType File -Path $StopFile -Force | Out-Null
  $deadline = (Get-Date).AddSeconds($StopSeconds)
  while ((Get-Date) -lt $deadline -and (FromInstallDir).Count -gt 0) { Start-Sleep -Seconds 2 }
  $left = @(FromInstallDir)
  if ($left.Count -gt 0) { Stop-Run $Name "still running after $StopSeconds s: $((@($left | ForEach-Object { $_.ProcessName }) | Select-Object -Unique) -join ', ')" }
  Pass $Name 'no Renaski or postgres process from the install folder is left'
}
function DbHash { if (Test-Path -LiteralPath $DbState) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $DbState).Hash } else { return $null } }

Say '=== Renaski Windows acceptance ==='
Say ('Stage: ' + $Stage + '    Time: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
try { $os = Get-CimInstance Win32_OperatingSystem; Say ('Windows: ' + $os.Caption + ' build ' + $os.BuildNumber + ' ' + $os.OSArchitecture) } catch { }
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = [bool]($id.Groups | Where-Object { $_.Value -eq 'S-1-5-32-544' })
Say ('Account is an administrator: ' + $admin + '    Profile folder plain ASCII: ' + (-not ($env:USERPROFILE -match '[^\x00-\x7F]')))
if ($admin) { Fail 'account' 'this account is an administrator; acceptance is run as a standard account' }

# ---- the installer --------------------------------------------------------------------------------------------
$found = @(Get-ChildItem -LiteralPath $ArtifactDir -File | Where-Object { $_.Name -like 'INTERNAL-TEST-ONLY_*.exe' -or $_.Name -match '^Renaski-Setup-\d+\.\d+\.\d+-x64\.exe$' })
if ($found.Count -ne 1) { Stop-Run 'artifact' "expected one installer in $ArtifactDir, found $($found.Count)" }
$installer = $found[0]
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $installer.FullName).Hash.ToLower()
$sumsFile = Join-Path $ArtifactDir 'SHA256SUMS'
if (-not (Test-Path -LiteralPath $sumsFile)) { Stop-Run 'artifact' 'no SHA256SUMS beside the installer' }
if ((Get-Content -Raw -LiteralPath $sumsFile) -notmatch [regex]::Escape("$hash  $($installer.Name)")) { Stop-Run 'artifact' "sha256 $hash is not listed for $($installer.Name) in SHA256SUMS" }
Pass 'artifact' "$($installer.Name), $($installer.Length) bytes, sha256 $hash matches SHA256SUMS"
$manifest = Get-ChildItem -LiteralPath $ArtifactDir -File -Filter '*-candidate-manifest.json' | Select-Object -First 1
if ($manifest) {
  $m = Get-Content -Raw -LiteralPath $manifest.FullName | ConvertFrom-Json
  if ($m.installer.sha256 -ne $hash) { Stop-Run 'manifest' "the candidate manifest names sha256 $($m.installer.sha256), not this installer" }
  Pass 'manifest' "candidate $($m.version) from commit $($m.commit); still to do on this file: $(@($m.stillToDoOnThisFile) -join ', ')"
} else { Say 'note  manifest : none (an internal test build)' }
$sig = Get-AuthenticodeSignature -LiteralPath $installer.FullName
Say ('note  signature : ' + $sig.Status + $(if ($sig.SignerCertificate) { ' by ' + $sig.SignerCertificate.Subject } else { '' }))
$zone = Get-Content -LiteralPath $installer.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue
Say ('note  downloaded from the internet (Zone.Identifier): ' + [bool]$zone + '. Without it Windows shows no SmartScreen dialog.')

if ($Stage -eq 'install') {
  if (Test-Path -LiteralPath $InstallDir) { Stop-Run 'clean' "$InstallDir already exists: not a clean account" }
  if (Test-Path -LiteralPath $DataDir) { Stop-Run 'clean' "$DataDir already exists: not a clean account" }
  Pass 'clean' 'no Renaski program or data folder on this account'

  # ---- 1. the runtime and the install ----------------------------------------------------------------------
  $rt = RuntimeVersion
  if (-not $rt -or $rt -lt $MinRuntime) {
    Say "note  runtime : $(if ($rt) { $rt } else { 'absent' }) (needs $MinRuntime)"
    $p = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
    if (Test-Path -LiteralPath (Join-Path $InstallDir 'Renaski.exe')) { Stop-Run 'run1-silent-no-runtime' "silent setup installed Renaski without the runtime (exit $($p.ExitCode))" }
    if ($p.ExitCode -eq 3) { Pass 'run1-silent-no-runtime' 'silent setup exited 3 and installed nothing' } else { Fail 'run1-silent-no-runtime' "silent setup installed nothing but exited $($p.ExitCode), not 3" }
    Wait-Enter ('Now double-click ' + $installer.Name + ' yourself, connected to the internet. Setup says it will download Microsoft''s runtime from Microsoft: press OK. Microsoft''s installer opens with Microsoft''s terms: accept, give the administrator password at UAC, and let Renaski finish installing. Do not start Renaski from setup''s last page.')
    $rt = RuntimeVersion
    if (-not $rt -or $rt -lt $MinRuntime) { Stop-Run 'run2-runtime' "the runtime reads $rt after setup" }
    Pass 'run2-runtime' "Microsoft's runtime $rt installed through setup"
    Ask 'run2-download' 'Did Setup say it would download Microsoft''s runtime from Microsoft before it did, and did Microsoft''s installer show Microsoft''s licence terms?'
    Ask 'run2-uac' 'Did Windows ask for the administrator password (UAC) only for Microsoft''s runtime, and did setup finish without an error?'
  } else {
    Say "note  runtime : $rt is installed. Runs 1 and 3 need a VM snapshot without it."
    Ask 'smartscreen' 'Double-click the installer once and look: if Windows shows a SmartScreen or "unknown publisher" warning, does it name the publisher you expect (or say unknown publisher while the file is unsigned)? Then CANCEL setup.'
    $p = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
    if ($p.ExitCode -ne 0) { Stop-Run 'install' "silent install exited $($p.ExitCode)" }
  }
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath (Join-Path $InstallDir 'Renaski.exe'))) { Start-Sleep -Seconds 3 }
  if (-not (Test-Path -LiteralPath (Join-Path $InstallDir 'Renaski.exe'))) { Stop-Run 'install' "$InstallDir\Renaski.exe is missing after setup" }
  Pass 'install' "Renaski is installed in $InstallDir"
  foreach ($f in @('d3dcompiler_47.dll')) { if (Test-Path -LiteralPath (Join-Path $InstallDir $f)) { Fail 'files' "$f is installed, though the record leaves it out" } else { Pass 'files' "$f is not shipped" } }

  # ---- 2. first launch, as a person sees it ------------------------------------------------------------------
  $url = Start-Renaski 'run4-first-launch'
  Ask 'run4-window' 'Is the Renaski window open on its first screen, with no "cannot open its protected data" message? Take a screenshot.'
  Ask 'run11-no-ai' 'Go through setup without entering any AI key (docs/qa/first-run-no-ai.md): finish setup, Find jobs, open Jobs and the board, change one job''s status. Did every step work without an AI key?'
  Ask 'run4-hebrew' 'Switch the language to Hebrew from the language menu. Does the page reload in Hebrew, reading right to left, with no blank page? Take a screenshot.'
  Ask 'run13-backup' 'Settings, Data: make a backup. Then add one job (paste any posting). Restore the backup. Is the job you added after the backup gone, and everything before it still there?'
  Wait-Enter 'Add one job by pasting a posting, so the next checks can see it is kept. Then quit Renaski with File > Exit (not the stop file).'
  $deadline = (Get-Date).AddSeconds($StopSeconds)
  while ((Get-Date) -lt $deadline -and (FromInstallDir).Count -gt 0) { Start-Sleep -Seconds 2 }
  if ((FromInstallDir).Count -gt 0) { Stop-Run 'run4-quit' "a process is still running $StopSeconds s after File > Exit" }
  Pass 'run4-quit' 'File > Exit left no Renaski or postgres process'

  # ---- 3. second launch: the data is kept ------------------------------------------------------------------
  $h = DbHash
  if (-not $h) { Stop-Run 'run4-data' 'the first start made no db.json' }
  Start-Renaski 'run4-second-launch' | Out-Null
  if ((DbHash) -ne $h) { Fail 'run4-data' 'db.json changed between two starts' } else { Pass 'run4-data' 'db.json unchanged across the second start' }
  Ask 'run4-job-kept' 'Is the job you added still on the Jobs page?'
  Ask 'run8-setup-while-open' 'With Renaski open, double-click the installer. Does setup ask you to close Renaski and wait, without an error? (Cancel setup after you have seen it.)'
  Stop-Renaski 'run4-stop'

  @{ dbHash = $h; installer = $installer.Name; sha256 = $hash; time = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $StateFile -Encoding UTF8
  Say 'NEXT  Restart Windows (Start > Power > Restart), sign in to this account again, and run this script with -Stage after-reboot.'
  if ($script:Failed.Count -gt 0) { Say ("RESULT  install stage: $($script:Failed.Count) failed: $($script:Failed -join ', ')") } else { Say 'RESULT  install stage passed' }
  Save
  exit ([int]($script:Failed.Count -gt 0))
}

if (-not (Test-Path -LiteralPath $StateFile)) { Stop-Run 'state' 'no renaski-qa-state.json on the Desktop: run the install stage first' }
$state = Get-Content -Raw -LiteralPath $StateFile | ConvertFrom-Json
if ($state.sha256 -ne $hash) { Stop-Run 'state' 'this is not the installer the install stage used' }

if ($Stage -eq 'after-reboot') {
  try { $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime } catch { $boot = $null }
  if ($boot -and $boot -lt [datetime]$state.time) { Stop-Run 'reboot' "Windows was not restarted since the install stage (last boot $boot)" }
  Pass 'reboot' "Windows restarted at $boot"
  if ((FromInstallDir).Count -gt 0) { Say 'note  Renaski is already running after the restart (it was set to start with Windows)' } else { Start-Renaski 'reboot-launch' | Out-Null }
  if ((DbHash) -ne $state.dbHash) { Fail 'reboot-data' 'db.json changed across the restart' } else { Pass 'reboot-data' 'db.json unchanged across the restart' }
  Ask 'reboot-job-kept' 'After the restart, is the job you added still on the Jobs page, in the language you chose?'
  Stop-Renaski 'reboot-stop'

  # ---- reinstall the same version, then uninstall ---------------------------------------------------------
  $p = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { Stop-Run 'run6-reinstall' "silent reinstall exited $($p.ExitCode)" }
  if ((DbHash) -ne $state.dbHash) { Fail 'run6-reinstall' 'the reinstall changed db.json' } else { Pass 'run6-reinstall' 'silent reinstall exited 0; db.json unchanged' }
  Wait-Enter 'Uninstall Renaski from Settings > Apps > Installed apps > Renaski > Uninstall.'
  $deadline = (Get-Date).AddSeconds(120)
  while ((Get-Date) -lt $deadline -and (Test-Path -LiteralPath (Join-Path $InstallDir 'Renaski.exe'))) { Start-Sleep -Seconds 2 }
  if (Test-Path -LiteralPath (Join-Path $InstallDir 'Renaski.exe')) { Fail 'run9-uninstall' 'Renaski.exe is still there after the uninstall' } else { Pass 'run9-uninstall' 'the program is gone' }
  if (-not (Test-Path -LiteralPath $DbState)) { Fail 'run9-data-kept' 'the uninstall removed the data folder' } else { Pass 'run9-data-kept' 'the data folder stayed' }
  Wait-Enter ('Install again: double-click ' + $installer.Name + ' and let it finish.')
  Start-Renaski 'run9-reinstall-launch' | Out-Null
  Ask 'run9-same-data' 'Does Renaski open with the same data as before (your job is there)?'
  Stop-Renaski 'run9-stop'
  if ($script:Failed.Count -gt 0) { Say ("RESULT  after-reboot stage: $($script:Failed.Count) failed: $($script:Failed -join ', ')") } else { Say 'RESULT  after-reboot stage passed. Send both reports from the Desktop.' }
  Save
  exit ([int]($script:Failed.Count -gt 0))
}
