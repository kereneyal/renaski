# Renaski setup: download Microsoft's Visual C++ Redistributable (x64) from Microsoft and check it.
#
# Setup runs this only when the x64 runtime is missing or older than the minimum (ADR 1081). It downloads
# Microsoft's own installer from Microsoft's permalink, and accepts the file only when:
#   - the download ended on a Microsoft host over HTTPS;
#   - its size is plausible;
#   - its Authenticode signature is Valid, the signer is Microsoft Corporation and the chain ends at a Microsoft root;
#   - it says it is the Microsoft Visual C++ Redistributable, and its FileVersion is the minimum or newer.
# It never runs the file: setup does, in front of the person, so Microsoft's terms and UAC are shown.
# Nothing is written outside -OutDir. The rule is mirrored in src/packaging/win-prereq.ts, and a test holds
# the URL, the publisher, the hosts and the exit codes of both to the same values.
#
# Exit codes (setup reads them; win-prereq.ts:FETCH_EXIT):
#   0  the checked file is at <OutDir>\vc_redist.x64.exe
#   10 no connection, or the download failed
#   11 the signature is not Valid
#   12 the signer or its chain is not Microsoft's
#   13 the file is not the Visual C++ Redistributable, or its version is under the minimum
#   14 the download ended on a host that is not Microsoft's, or its size is not plausible
#   15 this script could not run as expected

param(
  [Parameter(Mandatory = $true)][string]$OutDir,
  [Parameter(Mandatory = $true)][string]$MinVersion
)

$ErrorActionPreference = 'Stop'
$Url = 'https://aka.ms/vc14/vc_redist.x64.exe'
$Publisher = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US'
$RootPattern = '^CN=Microsoft Root Certificate Authority'
$HostPattern = '(^|\.)microsoft\.com$'
$MinBytes = 5MB
$MaxBytes = 100MB

try {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  $file = Join-Path $OutDir 'vc_redist.x64.exe'
  if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
} catch { Write-Output "could not prepare $OutDir : $($_.Exception.Message)"; exit 15 }

# ---- download ------------------------------------------------------------------------------------------------
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'
  $r = Invoke-WebRequest -Uri $Url -OutFile $file -PassThru -UseBasicParsing -TimeoutSec 300 -MaximumRedirection 5
  $final = $r.BaseResponse.ResponseUri
} catch { Write-Output "download failed: $($_.Exception.Message)"; exit 10 }
if (-not $final -or $final.Scheme -ne 'https' -or $final.Host -notmatch $HostPattern) { Write-Output "the download ended at $final, not on a Microsoft host over HTTPS"; exit 14 }
$size = (Get-Item -LiteralPath $file).Length
if ($size -lt $MinBytes -or $size -gt $MaxBytes) { Write-Output "the file is $size bytes, outside $MinBytes..$MaxBytes"; exit 14 }

# ---- signature and publisher --------------------------------------------------------------------------------
$sig = Get-AuthenticodeSignature -LiteralPath $file
if ($sig.Status -ne 'Valid') { Write-Output "Authenticode status $($sig.Status)"; exit 11 }
if ($sig.SignerCertificate.Subject -ne $Publisher) { Write-Output "signed by $($sig.SignerCertificate.Subject)"; exit 12 }
$chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
if (-not $chain.Build($sig.SignerCertificate)) { Write-Output 'the signer chain does not build'; exit 12 }
$root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate.Subject
if ($root -notmatch $RootPattern) { Write-Output "the chain ends at $root"; exit 12 }

# ---- what it is, and its version ----------------------------------------------------------------------------
$info = (Get-Item -LiteralPath $file).VersionInfo
if ($info.ProductName -notmatch '^Microsoft Visual C\+\+' -or $info.CompanyName -ne 'Microsoft Corporation') { Write-Output "product '$($info.ProductName)' by '$($info.CompanyName)'"; exit 13 }
$have = $null
try { $have = [version]($info.FileVersion -replace '[^\d\.].*$', '') } catch { }
if (-not $have -or $have -lt [version]$MinVersion) { Write-Output "FileVersion $($info.FileVersion) is under $MinVersion"; exit 13 }

Write-Output "checked: $($info.ProductName) $have, signed by Microsoft Corporation, $size bytes from $($final.Host)"
exit 0
