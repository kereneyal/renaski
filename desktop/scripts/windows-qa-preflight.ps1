# Renaski Windows QA preflight. READ-ONLY.
#
# Run once on the machine that will do the Windows acceptance (the physical PC, or the host of the
# VMs) before anything is installed. It says what this machine can run from
# docs/desktop-release/windows-qa-kit.md and what it cannot. It installs, enables, stops and
# deletes nothing, changes no setting, and reads no user data or secret. The one file it writes is
# a text report on the Desktop, with the Windows user name hidden.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\windows-qa-preflight.ps1
#
# Windows PowerShell 5.1, as the normal user; no Administrator needed. Written on macOS and not yet
# run on Windows: a line that fails prints its error and the rest still runs.

$ErrorActionPreference = 'Continue'
$script:Report = New-Object System.Collections.Generic.List[string]
$script:Verdicts = New-Object System.Collections.Generic.List[string]
function Out-Line([string]$Text) { $script:Report.Add($Text); Write-Host $Text }
function Verdict([string]$Text) { $script:Verdicts.Add($Text) }
function Redact([string]$Text) {
  if ([string]::IsNullOrEmpty($Text)) { return '' }
  return [regex]::Replace($Text, '(?i)(\\Users\\)[^\\\s"]+', '$1<user>')
}

Out-Line '=== Renaski Windows QA preflight (read-only) ==='
Out-Line ('Time: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '    PowerShell ' + $PSVersionTable.PSVersion.ToString())
Out-Line ''

# ---- 1. Windows -------------------------------------------------------------------------------------------------
Out-Line '--- 1. Windows ---'
$edition = ''
try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
  $edition = $os.Caption
  Out-Line ('Caption: ' + $os.Caption + '    Build: ' + $os.BuildNumber + '    ' + $os.OSArchitecture)
  if ([int]$os.BuildNumber -lt 22000) { Verdict 'STOP: this is not Windows 11 (build under 22000).' }
  if ($os.OSArchitecture -notmatch '64') { Verdict 'STOP: not a 64-bit Windows.' }
  Out-Line ('Memory: ' + [math]::Round($os.TotalVisibleMemorySize / 1MB, 1) + ' GB')
  if ($os.TotalVisibleMemorySize -lt 15 * 1MB) { Verdict 'VMs: under 16 GB of RAM; one VM at a time with 4 GB is the most this machine can hold.' }
} catch { Out-Line ('Could not read Windows: ' + $_.Exception.Message) }
Out-Line ('Processor architecture: ' + $env:PROCESSOR_ARCHITECTURE)
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Verdict 'STOP: Renaski is x64 only; this processor is not x64.' }
Out-Line ''

# ---- 2. Virtualisation, for the VM runs --------------------------------------------------------------------------
Out-Line '--- 2. Virtualisation ---'
try {
  $cpu = Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop | Select-Object -First 1
  $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
  Out-Line ('CPU: ' + $cpu.Name)
  Out-Line ('Virtualisation in firmware: ' + $cpu.VirtualizationFirmwareEnabled + '    SLAT: ' + $cpu.SecondLevelAddressTranslationExtensions + '    A hypervisor is running: ' + $cs.HypervisorPresent)
  if (-not $cs.HypervisorPresent -and -not $cpu.VirtualizationFirmwareEnabled) { Verdict 'VMs: virtualisation is off in the firmware. Turning it on is a change to this PC: only with your yes.' }
} catch { Out-Line ('Could not read the processor: ' + $_.Exception.Message) }
$hyperVPossible = $edition -match 'Pro|Enterprise|Education'
Out-Line ('Hyper-V possible on this edition: ' + $hyperVPossible)
if ($hyperVPossible) { Verdict 'VMs: Hyper-V is possible on this edition. Turning it on changes this PC and needs your yes.' }
else { Verdict 'VMs: this is Windows Home; Hyper-V is not offered. VirtualBox 7 or VMware Workstation Pro would be an install on this PC and needs your yes.' }
Out-Line ''

# ---- 3. Disk ------------------------------------------------------------------------------------------------------
Out-Line '--- 3. Disk ---'
try {
  $c = Get-PSDrive -Name C -ErrorAction Stop
  $freeGb = [math]::Round($c.Free / 1GB, 1)
  Out-Line ('Free on C: ' + $freeGb + ' GB')
  if ($freeGb -lt 5) { Verdict 'STOP: under 5 GB free on C:.' }
  elseif ($freeGb -lt 100) { Verdict ('VMs: ' + $freeGb + ' GB free; a VM and its snapshots want about 100 GB.') }
} catch { Out-Line ('Could not read C: ' + $_.Exception.Message) }
Out-Line ''

# ---- 4. This account ----------------------------------------------------------------------------------------------
Out-Line '--- 4. This account ---'
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Out-Line ('Running elevated as an administrator: ' + $isAdmin)
$adminMember = $false
try { $adminMember = [bool]($id.Groups | Where-Object { $_.Value -eq 'S-1-5-32-544' }) } catch { }
Out-Line ('Member of Administrators: ' + $adminMember)
if ($adminMember) { Verdict 'Account: this account is an administrator. The acceptance runs want a STANDARD account; a new local one is a change to this PC and needs your yes.' }
$profilePath = $env:USERPROFILE
$nonAscii = $profilePath -match '[^\x00-\x7F]'
Out-Line ('Profile folder is plain ASCII: ' + (-not $nonAscii))
$short = ''
try { $short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($profilePath).ShortPath } catch { }
Out-Line ('Profile folder has a short (8.3) name: ' + ($short -and $short -ne $profilePath))
Out-Line ''

# ---- 5. Short names on C: -----------------------------------------------------------------------------------------
Out-Line '--- 5. Short (8.3) names ---'
try {
  $v = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -ErrorAction Stop).NtfsDisable8dot3NameCreation
  $words = @{ 0 = 'made on every volume'; 1 = 'off on every volume'; 2 = 'set per volume'; 3 = 'off except on the system volume' }
  Out-Line ('NtfsDisable8dot3NameCreation: ' + $v + ' (' + $words[[int]$v] + ')')
  Verdict 'Unicode with no short names (run 10): do it in a VM where short names were turned off inside the VM. Never change this on your own PC.'
} catch { Out-Line ('Could not read the setting: ' + $_.Exception.Message) }
Out-Line ''

# ---- 6. Microsoft Visual C++ runtime (x64) ------------------------------------------------------------------------
Out-Line '--- 6. Microsoft Visual C++ runtime (x64) ---'
$min = [version]'14.52.37025.0'
$found = $null
foreach ($k in @('HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64')) {
  $r = Get-ItemProperty -Path $k -ErrorAction SilentlyContinue
  if ($r) { $ver = [version]"$($r.Major).$($r.Minor).$($r.Bld).$($r.Rbld)"; Out-Line ($k + ': ' + $ver); if (-not $found) { $found = $ver } }
  else { Out-Line ($k + ': absent') }
}
if (-not $found) { Verdict 'Runtime: absent. Runs 1-3 (setup without the runtime) can be done here once, before anything installs it. After that only a VM snapshot can repeat them.' }
elseif ($found -lt $min) { Verdict ('Runtime: ' + $found + ' is older than ' + $min + '; setup will offer Microsoft''s installer (run 2).') }
else { Verdict ('Runtime: ' + $found + ' is installed. Runs 1 and 3 need a VM snapshot without it; never uninstall it from this PC, other programs use it.') }
Out-Line ''

# ---- 7. Renaski already here? -------------------------------------------------------------------------------------
Out-Line '--- 7. Renaski on this machine ---'
$paths = @((Join-Path $env:LOCALAPPDATA 'Programs\Renaski'), (Join-Path $env:LOCALAPPDATA 'Renaski Desktop'), (Join-Path $env:LOCALAPPDATA 'Renaski Desktop Dev'))
$any = $false
foreach ($p in $paths) { $e = Test-Path -LiteralPath $p; if ($e) { $any = $true }; Out-Line ((Redact $p) + ': ' + $(if ($e) { 'present' } else { 'absent' })) }
$running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -in @('Renaski', 'postgres') })
Out-Line ('Renaski or postgres processes now: ' + $running.Count)
if ($any) { Verdict 'Clean start: Renaski was installed or run on this account before. Use an account that never ran it, or the first-run results do not count.' }
Out-Line ''

# ---- 8. SmartScreen ------------------------------------------------------------------------------------------------
Out-Line '--- 8. SmartScreen ---'
$ss = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System' -ErrorAction SilentlyContinue).EnableSmartScreen
Out-Line ('Policy EnableSmartScreen: ' + $(if ($null -eq $ss) { 'not set by policy (Windows default)' } else { $ss }))
Verdict 'SmartScreen: download the installer with a browser on this PC (not a copy from a USB stick), so Windows marks it as from the internet and shows what a user sees.'
Out-Line ''

Out-Line '=== What this machine can do ==='
foreach ($v in $script:Verdicts) { Out-Line ('- ' + $v) }

$out = Join-Path ([Environment]::GetFolderPath('Desktop')) ('renaski-qa-preflight-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.txt')
($script:Report | ForEach-Object { Redact $_ }) | Set-Content -LiteralPath $out -Encoding UTF8
Write-Host ''
Write-Host ('Report saved: ' + (Redact $out))
