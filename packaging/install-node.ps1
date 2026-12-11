# Windows PowerShell installer for lares-node (windows/amd64).
# Strictly validates SHA-256 against SHA256SUMS.txt before extracting or installing.
[CmdletBinding()]
param(
  [string]$Version = $env:LARES_VERSION,
  [string]$Repo = $(if ($env:LARES_REPO) { $env:LARES_REPO } else { "yeisme/lares" }),
  [string]$InstallDir = $(if ($env:LARES_INSTALL_DIR) { $env:LARES_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Lares\bin" })
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Resolve-LatestTag {
  param([string]$Repository)
  $apiUrl = "https://api.github.com/repos/$Repository/releases/latest"
  try {
    $release = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "lares-installer" }
    if ($release.tag_name) {
      return [string]$release.tag_name
    }
  } catch {
    throw "Failed to resolve latest release tag for $Repository. Pass -Version or set LARES_VERSION. ($($_.Exception.Message))"
  }
  throw "GitHub releases/latest response did not include tag_name for $Repository."
}

$Tag = if ([string]::IsNullOrWhiteSpace($Version)) {
  Resolve-LatestTag -Repository $Repo
} elseif ($Version.StartsWith("v")) {
  $Version
} else {
  "v$Version"
}

$Archive = "lares-node-windows-amd64.zip"
$BaseUrl = "https://github.com/$Repo/releases/download/$Tag"
$WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("lares-node-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

try {
  $ZipPath = Join-Path $WorkDir $Archive
  $SumsPath = Join-Path $WorkDir "SHA256SUMS.txt"

  Write-Host "Downloading $Archive ($Tag) from $Repo..."
  Invoke-WebRequest -Uri "$BaseUrl/$Archive" -OutFile $ZipPath -UseBasicParsing
  Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing

  $ExpectedSha = $null
  foreach ($rawLine in (Get-Content -Path $SumsPath)) {
    $line = $rawLine.Trim()
    if (-not $line -or $line.StartsWith("#")) { continue }
    if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
      $candidateHash = $Matches[1].ToLowerInvariant()
      $candidateName = [System.IO.Path]::GetFileName($Matches[2].Trim())
      if ($candidateName -eq $Archive) {
        $ExpectedSha = $candidateHash
        break
      }
    }
  }

  if (-not $ExpectedSha) {
    throw "Checksum entry missing or invalid in SHA256SUMS.txt for $Archive."
  }

  $ActualSha = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($ActualSha -ne $ExpectedSha) {
    throw "SHA-256 verification failed for $Archive! expected=$ExpectedSha actual=$ActualSha"
  }
  Write-Host "SHA-256 verified: $ActualSha"

  $ExtractDir = Join-Path $WorkDir "extract"
  Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force

  $SourceExe = Join-Path $ExtractDir "lares-node-windows-amd64.exe"
  if (-not (Test-Path $SourceExe)) {
    $FallbackExe = Join-Path $ExtractDir "lares-node.exe"
    if (Test-Path $FallbackExe) {
      $SourceExe = $FallbackExe
    } else {
      throw "Extracted archive did not contain lares-node-windows-amd64.exe or lares-node.exe."
    }
  }

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  $TargetExe = Join-Path $InstallDir "lares-node.exe"
  $StagedExe = Join-Path $InstallDir (".lares-node-" + [guid]::NewGuid().ToString("N") + ".tmp.exe")
  Copy-Item -Path $SourceExe -Destination $StagedExe -Force
  Move-Item -Path $StagedExe -Destination $TargetExe -Force

  Write-Host "Installed lares-node.exe to $TargetExe"
  $pathEntries = ($env:PATH -split ';') | ForEach-Object { $_.TrimEnd('\') }
  if ($pathEntries -notcontains $InstallDir.TrimEnd('\')) {
    Write-Host "Add $InstallDir to your PATH:"
    Write-Host "  [Environment]::SetEnvironmentVariable('PATH', `"$env:PATH;$InstallDir`", 'User')"
  }

  & $TargetExe version
} finally {
  if (Test-Path $WorkDir) {
    Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
