# The junction feasibility probe (ADR 1076, proposed), run on a throwaway CI
# runner. The runner's own account is an administrator, so it only PREPARES the
# machine: two standard local accounts (one named in Hebrew), the Postgres
# package, and the "log on as a batch job" right a scheduled task needs. Every
# step that matters runs as one of those standard accounts (user-steps.ps1).
# This touches the throwaway runner only, never a person's computer.
$ErrorActionPreference = 'Stop'
$probe = 'C:\probe'
$outDir = Join-Path $probe 'out'
$pgUrl = 'https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-16.16.0-beta.19.tgz'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$results = [ordered]@{}

# The Hebrew account's name, built from code points so this file stays ASCII.
$userA = (-join ([char[]](0x05D0, 0x05D9, 0x05D9, 0x05DC))) + 'QA'
$userB = 'probeother'

function Say([string] $line) { Write-Host $line }

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class ProbeLsa {
  [StructLayout(LayoutKind.Sequential)] struct LSA_UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct LSA_OBJECT_ATTRIBUTES { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
  [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr systemName, ref LSA_OBJECT_ATTRIBUTES attrs, uint access, out IntPtr handle);
  [DllImport("advapi32.dll")] static extern uint LsaAddAccountRights(IntPtr handle, byte[] sid, LSA_UNICODE_STRING[] rights, uint count);
  [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr handle);
  [DllImport("advapi32.dll")] static extern uint LsaNtStatusToWinError(uint status);
  public static void Grant(string sid, string right) {
    var attrs = new LSA_OBJECT_ATTRIBUTES(); IntPtr h;
    uint r = LsaOpenPolicy(IntPtr.Zero, ref attrs, 0x000F0FFF, out h);
    if (r != 0) throw new Exception("LsaOpenPolicy " + LsaNtStatusToWinError(r));
    var s = new SecurityIdentifier(sid); var b = new byte[s.BinaryLength]; s.GetBinaryForm(b, 0);
    var u = new LSA_UNICODE_STRING(); u.Buffer = Marshal.StringToHGlobalUni(right); u.Length = (ushort)(right.Length * 2); u.MaximumLength = (ushort)(u.Length + 2);
    r = LsaAddAccountRights(h, b, new[] { u }, 1); LsaClose(h); Marshal.FreeHGlobal(u.Buffer);
    if (r != 0) throw new Exception("LsaAddAccountRights " + LsaNtStatusToWinError(r));
  }
}
'@

function New-StandardUser([string] $name) {
  $pw = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(18)) + 'a1!'
  $secure = ConvertTo-SecureString $pw -AsPlainText -Force
  $u = New-LocalUser -Name $name -Password $secure -PasswordNeverExpires -AccountNeverExpires
  Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $u
  [ProbeLsa]::Grant($u.SID.Value, 'SeBatchLogonRight')
  $admins = @(Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.SID.Value -eq $u.SID.Value })
  if ($admins.Count -ne 0) { throw "$name is an administrator" }
  return [pscustomobject]@{ Name = $name; Password = $pw; Sid = $u.SID.Value }
}

function Run-As($user, [string] $step, [string] $extra = '') {
  $out = Join-Path $outDir "$step-$($user.Sid).txt"
  $script = Join-Path $probe 'user-steps.ps1'
  $pwsh = (Get-Command pwsh).Source
  $action = New-ScheduledTaskAction -Execute $pwsh -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" -Step $step -Out `"$out`" $extra"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
  $task = "renaski-probe-$step"
  Register-ScheduledTask -TaskName $task -Action $action -Settings $settings -User "$env:COMPUTERNAME\$($user.Name)" -Password $user.Password -RunLevel Limited -Force | Out-Null
  Start-ScheduledTask -TaskName $task
  $deadline = (Get-Date).AddMinutes(5)
  do {
    Start-Sleep -Seconds 2
    $code = (Get-ScheduledTaskInfo -TaskName $task).LastTaskResult
    $state = (Get-ScheduledTask -TaskName $task).State
  } while (($state -eq 'Running' -or $code -in @(267009, 267011)) -and (Get-Date) -lt $deadline)
  Unregister-ScheduledTask -TaskName $task -Confirm:$false
  if (Test-Path -LiteralPath $out) { Get-Content -LiteralPath $out -Encoding utf8 | ForEach-Object { Say "  $_" } } else { Say "  (no output; task result $code)" }
  $results["$step ($($user.Name -replace '[^\x20-\x7e]', '*'))"] = ($code -eq 0)
  return ($code -eq 0)
}

New-Item -ItemType Directory -Path $outDir -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $here 'user-steps.ps1') -Destination $probe
& icacls.exe $outDir /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
Invoke-WebRequest -Uri $pgUrl -OutFile (Join-Path $probe 'pg.tgz')
New-Item -ItemType Directory -Path (Join-Path $probe 'pgx') -Force | Out-Null
& tar.exe -xzf (Join-Path $probe 'pg.tgz') -C (Join-Path $probe 'pgx')
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
Say "8.3 names on C: $((& fsutil.exe 8dot3name query C:) -join ' ')"

# No 8.3 names for anything made from here on, the accounts' profiles included: the
# machines ADR 1076 is for. A volume setting of this throwaway runner, never a product step.
& fsutil.exe 8dot3name set C: 1 | Out-Null
Say "8.3 names on C: now $((& fsutil.exe 8dot3name query C:) -join ' ')"
$a = New-StandardUser $userA
$b = New-StandardUser $userB
Say "accounts: A (Hebrew name) $($a.Sid), B $($b.Sid); both members of Users only"

Say '--- B pre-creates a trap folder named for A'
Run-As $b 'squat' "-OtherSid $($a.Sid)" | Out-Null
Say '--- A meets the trap'
Run-As $a 'refuse' | Out-Null
# The trap is cleared by an administrator, as the product's message will ask.
$trap = Join-Path $env:ProgramData "Renaski-$($a.Sid)"
[IO.Directory]::Delete((Join-Path $trap 'pkg'), $false)
[IO.Directory]::Delete($trap, $false)

Say '--- A: profile'
Run-As $a 'profile' | Out-Null
$profileDir = (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $a.Sid }).LocalPath
Say "A's profile folder is non-ASCII: $([bool]($profileDir -match '[^\x20-\x7e]'))"
$short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($profileDir).ShortPath
$stripped = [bool]($short -match '[^\x20-\x7e]')
Say "A's profile folder has no short name (its 8.3 path is not ASCII): $stripped"
$results['8.3 name removed from the profile folder'] = $stripped

Say '--- A: junctions, initdb, start, stop'
Run-As $a 'main' | Out-Null
Say '--- B tries A''s folder'
Run-As $b 'isolation' "-OtherSid $($a.Sid)" | Out-Null
Say '--- A: backup, restore, re-made links, upgrade, uninstall'
Run-As $a 'lifecycle' | Out-Null

$results['nothing left in ProgramData for A'] = -not (Test-Path -LiteralPath (Join-Path $env:ProgramData "Renaski-$($a.Sid)"))
Say '--- summary'
$results.GetEnumerator() | ForEach-Object { Say ("{0,-5} {1}" -f $(if ($_.Value) { 'ok' } else { 'FAIL' }), $_.Key) }
if ($results.Values -contains $false) { exit 1 }
