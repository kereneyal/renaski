# The junction feasibility probe (ADR 1076, proposed): the steps a STANDARD Windows
# account runs. Started by admin-setup.ps1 through a scheduled task as that account.
# Synthetic data only. No non-ASCII literal in this file: the Unicode comes from
# the account's own profile path.
param(
  [Parameter(Mandatory)] [string] $Step,
  [Parameter(Mandatory)] [string] $Out,
  [string] $OtherSid = '',
  [string] $PgSource = 'C:\probe\pgx\package'
)
$ErrorActionPreference = 'Stop'
$script:failed = 0
$script:nativeCalls = 0
function Say([string] $line) { Add-Content -LiteralPath $Out -Value $line -Encoding utf8 }
function Check([bool] $ok, [string] $what) {
  if ($ok) { Say "ok    $what" } else { Say "FAIL  $what"; $script:failed++ }
}

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$mySid = $me.User.Value
$local = $env:LOCALAPPDATA
$data = Join-Path $local 'Renaski Desktop'
$pkg = Join-Path $local 'Programs\Renaski'
$pkg2 = Join-Path $local 'Programs\Renaski-next'
$linkDir = Join-Path $env:ProgramData "Renaski-$mySid"
$pkgLink = Join-Path $linkDir 'pkg'
$dataLink = Join-Path $linkDir 'data'
$port = 55432

function Is-Admin {
  $p = [Security.Principal.WindowsPrincipal]::new($me)
  ($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) -or (@($me.Groups | Where-Object { $_.Value -eq 'S-1-5-32-544' }).Count -gt 0)
}

# The product's rule for the link folder: ours (owner), protected, only us and SYSTEM.
function Folder-Verdict([string] $dir, [string] $sid) {
  if (-not (Test-Path -LiteralPath $dir)) { return 'absent' }
  $item = Get-Item -LiteralPath $dir -Force
  if ($item.LinkType) { return 'is-a-link' }
  try { $acl = Get-Acl -LiteralPath $dir } catch { return "unreadable: $($_.Exception.Message)" }
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $sid) { return "foreign-owner $owner" }
  if (-not $acl.AreAccessRulesProtected) { return 'inherits' }
  foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($r.AccessControlType -ne 'Allow') { continue }
    if ($r.IdentityReference.Value -notin @($sid, 'S-1-5-18')) { return "extra-entry $($r.IdentityReference.Value)" }
  }
  foreach ($child in Get-ChildItem -LiteralPath $dir -Force) {
    if ($child.Name -notin @('pkg', 'data') -or $child.LinkType -ne 'Junction') { return "unexpected-entry $($child.Name)" }
  }
  return 'ours'
}

function Make-LinkFolder {
  New-Item -ItemType Directory -Path $linkDir | Out-Null
  $o = & icacls.exe $linkDir /inheritance:r /grant:r "*${mySid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' 2>&1
  if ($LASTEXITCODE -ne 0) { throw "icacls: $o" }
}

function Link([string] $link, [string] $target) {
  New-Item -ItemType Junction -Path $link -Target $target | Out-Null
  $i = Get-Item -LiteralPath $link -Force
  $t = [string]$i.Target
  return ($i.LinkType -eq 'Junction') -and ($t.TrimEnd('\') -ieq $target.TrimEnd('\'))
}

# Removes a junction itself, never what it points at.
function Unlink([string] $link) {
  $i = Get-Item -LiteralPath $link -Force
  if ($i.LinkType -ne 'Junction') { throw "$link is not a junction" }
  [IO.Directory]::Delete($link, $false)
}

function Pg([string] $exe) { Join-Path $pkgLink "native\bin\$exe.exe" }
# A native call with its output in a file (never a pipe a server child could hold) and a hard time limit.
function Native([string] $exe, [string] $argLine, [int] $seconds = 90) {
  # A file of its own per call: a server started by an earlier call still holds that call's file open.
  $script:nativeCalls++
  $log = Join-Path (Split-Path -Parent $Out) ("native-$mySid-$Step-$($script:nativeCalls).txt")
  $psi = [Diagnostics.ProcessStartInfo]::new('cmd.exe', "/d /c `"`"$exe`" $argLine > `"$log`" 2>&1`"")
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $p = [Diagnostics.Process]::Start($psi)
  if (-not $p.WaitForExit($seconds * 1000)) { $p.Kill($true); Say "      $exe did not end in $seconds s"; return -1 }
  if ($p.ExitCode -ne 0 -and (Test-Path -LiteralPath $log)) { Say ("      " + ((Get-Content -LiteralPath $log -Tail 5) -join ' | ')) }
  return $p.ExitCode
}
function PgLogTail { if (Test-Path -LiteralPath (Join-Path $data 'postgres.log')) { Say ("      log: " + ((Get-Content -LiteralPath (Join-Path $data 'postgres.log') -Tail 6) -join ' | ')) } }
function Start-Pg { $c = Native (Pg 'pg_ctl') "start -w -t 60 -D `"$dataLink\postgres`" -l `"$dataLink\postgres.log`" -o `"-p $port`"" 120; if ($c -ne 0) { PgLogTail }; $c -eq 0 }
function Stop-Pg { $c = Native (Pg 'pg_ctl') "stop -w -t 60 -D `"$dataLink\postgres`" -m fast" 120; if ($c -ne 0) { PgLogTail }; $c -eq 0 }
function Sql([string] $text) { ($text | & (Pg 'postgres') --single -D "$dataLink\postgres" postgres 2>&1) -join "`n" }
function Has-Marker { (Sql 'select x from probe_marker;') -match 'x = "42"' }
function Reparse-Free([string] $dir) { @(Get-ChildItem -LiteralPath $dir -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue).Count -eq 0 }

try {
  Say "step $Step as $($me.Name) ($mySid)"
  Check (-not (Is-Admin)) 'this account is not an administrator and the token is not elevated'
  Check ([bool]$local) "the profile is loaded (LOCALAPPDATA = $local)"

  switch ($Step) {
    'profile' {
      $nonAscii = $local -match '[^\x20-\x7e]'
      Check $nonAscii 'the profile path has non-ASCII letters'
    }

    'squat' {
      # Another standard account prepares a trap for $OtherSid.
      $trap = Join-Path $env:ProgramData "Renaski-$OtherSid"
      $mine = Join-Path $local 'trap-target'
      New-Item -ItemType Directory -Path $mine -Force | Out-Null
      New-Item -ItemType Directory -Path $trap | Out-Null
      Check (Link (Join-Path $trap 'pkg') $mine) 'a standard user can pre-create another account''s link folder with a junction to its own folder'
    }

    'refuse' {
      $v = Folder-Verdict $linkDir $mySid
      Check ($v -like 'foreign-owner*') "a link folder made by someone else is refused ($v)"
      Check (-not (Test-Path -LiteralPath (Join-Path $data 'postgres'))) 'nothing was made in the data folder'
    }

    'main' {
      $sfo = New-Object -ComObject Scripting.FileSystemObject
      New-Item -ItemType Directory -Path $data -Force | Out-Null
      $short = $sfo.GetFolder($data).ShortPath
      Check (-not ($short -match '^[\x20-\x7e]*$')) 'no usable 8.3 path for the data folder (the case junctions are for)'
      & robocopy.exe $PgSource $pkg /E /R:0 /W:0 /NFL /NDL /NJH /NJS | Out-Null
      Check ($LASTEXITCODE -lt 8 -and (Test-Path -LiteralPath (Join-Path $pkg 'native\bin\initdb.exe'))) 'the Postgres package sits in the account''s own (non-ASCII) Programs folder'
      Check ((Folder-Verdict $linkDir $mySid) -eq 'absent') 'no link folder yet'
      Make-LinkFolder
      Check ((Folder-Verdict $linkDir $mySid) -eq 'ours') 'a standard user made its link folder in ProgramData: owner itself, protected, only itself and SYSTEM'
      Check (Link $pkgLink $pkg) 'junction pkg made by a standard user, target checked'
      Check (Link $dataLink $data) 'junction data made by a standard user, target checked'
      Check ((Folder-Verdict $linkDir $mySid) -eq 'ours') 'the folder still passes with its two junctions'
      Set-Content -LiteralPath (Join-Path $data 'pw.txt') -Value 'probe-password' -Encoding ascii
      $c = Native (Pg 'initdb') "--pgdata=`"$dataLink\postgres`" --auth=scram-sha-256 --username=renaski --pwfile=`"$dataLink\pw.txt`" --encoding=UTF8 --locale-provider=icu --icu-locale=und --locale=C" 180
      Check ($c -eq 0) 'initdb through the junctions'
      Remove-Item -LiteralPath (Join-Path $data 'pw.txt')
      Check (Test-Path -LiteralPath (Join-Path $data 'postgres\PG_VERSION')) 'the cluster''s files are in the real (non-ASCII) data folder'
      Add-Content -LiteralPath (Join-Path $data 'postgres\postgresql.conf') -Value "listen_addresses = '127.0.0.1'`nunix_socket_directories = ''`ntimezone = 'UTC'" -Encoding ascii
      $o = Sql "create table probe_marker(x int);`ninsert into probe_marker values (42);"
      Check (Has-Marker) 'a row written and read back in single-user mode'
      Check (Start-Pg) 'pg_ctl start'
      Check (Stop-Pg) 'pg_ctl stop'
      Check (Start-Pg) 'pg_ctl start again'
      Check (Stop-Pg) 'pg_ctl stop again'
      Check (Reparse-Free $data) 'the data folder holds no link of any kind'
    }

    'isolation' {
      # The other account tries the first account's link folder and data.
      $target = Join-Path $env:ProgramData "Renaski-$OtherSid"
      $denied = { param($block) try { & $block; $false } catch { $true } }
      Check (& $denied { Get-ChildItem -LiteralPath $target -Force -ErrorAction Stop | Out-Null }) 'another account cannot list the link folder'
      Check (& $denied { Get-ChildItem -LiteralPath "$target\data" -Force -ErrorAction Stop | Out-Null }) 'another account cannot read the data through the junction'
      Check (& $denied { New-Item -ItemType File -Path "$target\x.txt" -ErrorAction Stop | Out-Null }) 'another account cannot add a file to the link folder'
      Check (& $denied { [IO.Directory]::Delete("$target\pkg", $false) }) 'another account cannot remove or replace the pkg junction'
      Check (& $denied { Set-Acl -LiteralPath $target -AclObject (Get-Acl -LiteralPath $env:TEMP) -ErrorAction Stop }) 'another account cannot change the folder''s permissions'
    }

    'lifecycle' {
      Check ((Folder-Verdict $linkDir $mySid) -eq 'ours') 'the link folder is still ours after the other account''s attempts'
      # Backup: the launcher's daily copy reads the data folder by its long path.
      $copy = Join-Path $local 'Renaski backup copy'
      & robocopy.exe $data $copy /E /R:0 /W:0 /NFL /NDL /NJH /NJS | Out-Null
      Check ($LASTEXITCODE -lt 8 -and (Reparse-Free $copy) -and (Test-Path -LiteralPath (Join-Path $copy 'postgres\PG_VERSION'))) 'backup copy of the data folder: complete, no link inside'
      # Restore: the copy goes back in place; the links are unchanged and still lead there.
      Rename-Item -LiteralPath $data -NewName 'Renaski Desktop.lost'
      Check (-not (Test-Path -LiteralPath "$dataLink\postgres")) 'with the data gone, the data junction leads nowhere'
      & robocopy.exe $copy $data /E /R:0 /W:0 /NFL /NDL /NJH /NJS | Out-Null
      Check ((Folder-Verdict $linkDir $mySid) -eq 'ours' -and (Has-Marker)) 'restored: the same junction opens the restored cluster, marker row there'
      Check ((Start-Pg) -and (Stop-Pg)) 'the restored cluster starts and stops'
      # A machine where the links are missing (restore onto a new PC): made again.
      Unlink $pkgLink; Unlink $dataLink
      Check (Link $pkgLink $pkg) 'pkg junction made again'
      Check (Link $dataLink $data) 'data junction made again'
      Check ((Start-Pg) -and (Stop-Pg)) 'starts and stops through the re-made junctions'
      # Upgrade: the app lands in another folder; pkg is re-pointed.
      & robocopy.exe $pkg $pkg2 /E /R:0 /W:0 /NFL /NDL /NJH /NJS | Out-Null
      Unlink $pkgLink
      Check (Test-Path -LiteralPath (Join-Path $pkg 'native\bin\initdb.exe')) 'removing the junction left its target untouched'
      Check (Link $pkgLink $pkg2) 'pkg re-pointed at the new app folder'
      Check ((Start-Pg) -and (Stop-Pg) -and (Has-Marker)) 'the existing cluster starts from the new app folder, marker row there'
      # Uninstall: the two links and the folder go, nothing else.
      Unlink $pkgLink; Unlink $dataLink
      [IO.Directory]::Delete($linkDir, $false)
      Check (-not (Test-Path -LiteralPath $linkDir)) 'uninstall: the link folder is gone'
      Check ((Test-Path -LiteralPath (Join-Path $data 'postgres\PG_VERSION')) -and (Test-Path -LiteralPath (Join-Path $pkg2 'native\bin\initdb.exe'))) 'uninstall: the data and the app folder are untouched'
    }

    default { throw "unknown step $Step" }
  }
} catch {
  Say "FAIL  $Step stopped: $($_.Exception.Message)"
  $script:failed++
}
Say "step $Step done, $script:failed failed"
exit ([int]($script:failed -gt 0))
