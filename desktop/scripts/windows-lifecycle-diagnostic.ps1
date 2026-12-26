# Renaski lifecycle diagnostic for Windows. READ-ONLY.
#
# What it does: lists the Renaski, Electron/Node and PostgreSQL processes with their parent process IDs, paths and
# command lines (redacted); finds the profile data folder and the PostgreSQL cluster and port from the server's own
# lock file; extracts the last 300 lines of desktop.log (redacted); and writes one text report to the Desktop, which
# it also prints.
#
# What it never does: stop, start or kill any process; delete, move or change any file; change the registry, the
# database, secrets or settings; read user data, database contents or secret files. The only file it writes is the
# report on the Desktop.
#
# Run in PowerShell 5.1 (Windows PowerShell), as the same Windows user that runs Renaski:
#   powershell -NoProfile -ExecutionPolicy Bypass -File "<path to this script>"
# Nothing here has been run on Windows yet; it was checked for PowerShell 5.1 syntax only.

$ErrorActionPreference = 'Continue'
$script:Report = New-Object System.Collections.Generic.List[string]

function Out-Line {
  param([string]$Text)
  $script:Report.Add($Text)
  Write-Host $Text
}

# Removes secrets, connection strings, e-mail addresses, IPv4 addresses and the Windows user name from any text
# shown or saved. It is a best effort: anything it misses is still shown, so read the report before sharing it.
function Redact {
  param([string]$Text)
  if ([string]::IsNullOrEmpty($Text)) { return '' }
  $t = $Text
  $t = [regex]::Replace($t, '(?i)postgres(?:ql)?://[^\s"''<>]+', 'postgresql://<redacted-url>')
  $t = [regex]::Replace($t, '(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+', 'Bearer <redacted>')
  $t = [regex]::Replace($t, '\bsk-[A-Za-z0-9_-]{16,}', '<redacted-key>')
  $t = [regex]::Replace($t, '(?i)((?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|set-cookie|dsn|database_url|apikey)"?\s*[=:]\s*)(?:"[^"]*"|''[^'']*''|[^\s,;&"]+)', '$1<redacted>')
  $t = [regex]::Replace($t, '(?i)(--[A-Za-z0-9-]*(?:pass|secret|token|key|cookie)[A-Za-z0-9-]*)(\s+|=)(?:"[^"]*"|\S+)', '$1$2<redacted>')
  $t = [regex]::Replace($t, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '<email>')
  $t = [regex]::Replace($t, '\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b', '<ip>')
  $t = [regex]::Replace($t, '(?i)(\\Users\\)[^\\\s"]+', '$1<user>')
  return $t
}

function Get-DesktopFolder {
  try {
    $d = [Environment]::GetFolderPath('Desktop')
    if ($d) { return $d }
  } catch { }
  return (Join-Path $env:USERPROFILE 'Desktop')
}

# Renaski's own profile folders (production and development), and the legacy source-run folder.
$localAppData = $env:LOCALAPPDATA
$roamingAppData = $env:APPDATA
$dataRoots = @(
  (Join-Path $localAppData 'Renaski Desktop'),
  (Join-Path $localAppData 'Renaski Desktop Dev'),
  (Join-Path $roamingAppData 'Renaski')
)
$installRoots = @(
  (Join-Path $localAppData 'Programs\Renaski'),
  (Join-Path $localAppData 'Programs\renaski-desktop-dev')
)

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Out-Line '=== Renaski lifecycle diagnostic (read-only) ==='
Out-Line ('Time: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '   PowerShell ' + $PSVersionTable.PSVersion.ToString())
Out-Line 'Secrets, connection strings, e-mail addresses, IP addresses and the Windows user name are redacted.'
Out-Line ''

# ---- 1. Processes -------------------------------------------------------------------------------------------------
Out-Line '--- 1. Processes (Renaski, Electron/Node, PostgreSQL) ---'
$all = @()
try {
  $all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
} catch {
  Out-Line ('Could not list processes: ' + (Redact $_.Exception.Message))
}
$byId = @{}
foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }

$renaskiPattern = 'renaski'
$candidates = @()
foreach ($p in $all) {
  $name = [string]$p.Name
  $path = [string]$p.ExecutablePath
  $cmd = [string]$p.CommandLine
  $isRenaski = ($path -match $renaskiPattern) -or ($cmd -match $renaskiPattern) -or ($name -match '^Renaski')
  $isNodeOrElectron = $name -match '^(electron|node)\.exe$'
  $isPostgres = $name -match '^(postgres|pg_ctl|initdb|pg_ctl\.exe)$' -or $name -match '^(postgres|pg_ctl|initdb)\.exe$'
  if ($isRenaski -or $isNodeOrElectron -or $isPostgres) {
    # Node and Electron are listed only when they belong to a Renaski path, so unrelated programs stay out.
    if (($isNodeOrElectron -or $isPostgres) -and -not $isRenaski) { continue }
    $candidates += $p
  }
}

if ($candidates.Count -eq 0) {
  Out-Line 'No Renaski, Electron/Node or PostgreSQL process was found.'
}
foreach ($p in ($candidates | Sort-Object ProcessId)) {
  $parentId = [int]$p.ParentProcessId
  $parentAlive = $byId.ContainsKey($parentId)
  $started = ''
  try { if ($p.CreationDate) { $started = ([datetime]$p.CreationDate).ToString('yyyy-MM-dd HH:mm:ss') } } catch { }
  Out-Line ('PID ' + $p.ProcessId + '  ParentProcessId ' + $parentId + '  (parent ' + $(if ($parentAlive) { 'running' } else { 'not running' }) + ')')
  Out-Line ('    Name: ' + $p.Name)
  Out-Line ('    Started: ' + $(if ($started) { $started } else { 'unknown' }))
  Out-Line ('    Path: ' + (Redact ([string]$p.ExecutablePath)))
  Out-Line ('    CommandLine: ' + (Redact ([string]$p.CommandLine)))
}
Out-Line ''

# ---- 2. Data folders, Postgres cluster and port --------------------------------------------------------------------
Out-Line '--- 2. Profile folders and PostgreSQL cluster ---'
$foundLogs = @()
$notFound = @()
foreach ($root in $dataRoots) {
  $exists = Test-Path -LiteralPath $root
  Out-Line ('Data folder: ' + (Redact $root) + '  ' + $(if ($exists) { '(exists)' } else { '(not found)' }))
  if (-not $exists) { continue }

  $pidFile = Join-Path $root 'postgres\postmaster.pid'
  if (Test-Path -LiteralPath $pidFile) {
    try {
      $fs = New-Object System.IO.FileStream($pidFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
      $sr = New-Object System.IO.StreamReader($fs)
      $head = @()
      for ($i = 0; $i -lt 6 -and -not $sr.EndOfStream; $i++) { $head += $sr.ReadLine() }
      $sr.Close()
      # Lines of postmaster.pid: PID, data directory, start time, port, socket directory, listen address, shared memory key.
      # Only the PID, port and start time are shown; the data directory is shown redacted.
      Out-Line ('    postmaster.pid: PID ' + $head[0] + ', port ' + $(if ($head.Count -gt 3) { $head[3] } else { 'unknown' }) + ', started ' + $(if ($head.Count -gt 2) { $head[2] } else { 'unknown' }))
    } catch {
      Out-Line ('    postmaster.pid: could not be read (' + (Redact $_.Exception.Message) + ')')
    }
  } else {
    Out-Line '    postmaster.pid: not present (no running PostgreSQL cluster recorded here)'
  }

  foreach ($p in $candidates) {
    if ([string]$p.Name -notmatch '^postgres') { continue }
    $cmd = [string]$p.CommandLine
    $dir = ''
    if ($cmd -match '-D\s+"([^"]+)"') { $dir = $matches[1] } elseif ($cmd -match '-D\s+(\S+)') { $dir = $matches[1] }
    $port = ''
    if ($cmd -match '-p\s*(\d+)') { $port = $matches[1] }
    if ($dir -or $port) {
      Out-Line ('    postgres PID ' + $p.ProcessId + ': data directory ' + $(if ($dir) { Redact $dir } else { 'not in the command line' }) + ', port ' + $(if ($port) { $port } else { 'not in the command line' }))
    }
  }
  $logPath = Join-Path $root 'logs\desktop.log'
  if (Test-Path -LiteralPath $logPath) { $foundLogs += $logPath } else { $notFound += $logPath }
}
foreach ($root in $installRoots) {
  Out-Line ('Install folder: ' + (Redact $root) + '  ' + $(if (Test-Path -LiteralPath $root) { '(exists)' } else { '(not found)' }))
}
Out-Line ''

# ---- 3. desktop.log -------------------------------------------------------------------------------------------------
Out-Line '--- 3. desktop.log (last 300 lines, redacted) ---'
if ($foundLogs.Count -eq 0) {
  Out-Line 'desktop.log was not found. Paths checked:'
  foreach ($path in $notFound) { Out-Line ('    ' + (Redact $path)) }
} else {
  foreach ($logPath in $foundLogs) {
    Out-Line ('Read: ' + (Redact $logPath))
    $tail = New-Object System.Collections.Generic.Queue[string]
    try {
      $fs = New-Object System.IO.FileStream($logPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
      $sr = New-Object System.IO.StreamReader($fs)
      while (-not $sr.EndOfStream) {
        $tail.Enqueue($sr.ReadLine())
        if ($tail.Count -gt 300) { [void]$tail.Dequeue() }
      }
      $sr.Close()
      foreach ($line in $tail) { Out-Line ('    ' + (Redact $line)) }
    } catch {
      Out-Line ('    could not be read: ' + (Redact $_.Exception.Message))
    }
  }
}
Out-Line ''
Out-Line '=== end of report ==='

# ---- 4. Save to the Desktop (the only file this script writes) ------------------------------------------------------
$desktop = Get-DesktopFolder
$reportPath = Join-Path $desktop ('renaski-lifecycle-diagnostic-' + $stamp + '.txt')
try {
  $script:Report | Out-File -LiteralPath $reportPath -Encoding utf8
  Write-Host ''
  Write-Host ('Report saved to: ' + $reportPath)
} catch {
  Write-Host ('Could not save the report to the Desktop: ' + (Redact $_.Exception.Message))
}
