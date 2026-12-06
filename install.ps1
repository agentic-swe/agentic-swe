$ErrorActionPreference = "Stop"

# Latest published release tag and the SHA-256 of the .zip this script downloads for it.
# Set together by scripts/installer-pin.cjs after the founder publishes a release (docs/RELEASE-CHECKLIST.md).
$DefaultRef = "v3.4.0"
$DefaultSha256 = "60224da704363fedefe3a49250adb9ba72dce8637d599ecbd8170ce26327189a"

$Repo = if ($env:AGENTIC_SWE_REPO) { $env:AGENTIC_SWE_REPO } else { "agentic-swe/agentic-swe" }
$Ref = if ($env:AGENTIC_SWE_REF) { $env:AGENTIC_SWE_REF } else { $DefaultRef }
$InstallDir = if ($env:AGENTIC_SWE_HOME) { $env:AGENTIC_SWE_HOME } else { Join-Path $HOME ".local\share\agentic-swe" }
$BinDir = if ($env:AGENTIC_SWE_BIN_DIR) { $env:AGENTIC_SWE_BIN_DIR } else { Join-Path $HOME ".local\bin" }

# Release tags from v4.0.0 on ship agentic-swe-<tag>.zip as a release asset listed in SHA256SUMS;
# older tags and branches use GitHub's generated source archive.
$ReleaseAssetTagRe = '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$'
$ReleaseAsset = ($Ref -cmatch $ReleaseAssetTagRe) -and ($Matches[1].Length -gt 1 -or [int]$Matches[1] -ge 4)
$ArchiveUrl = if ($env:AGENTIC_SWE_ARCHIVE_URL) {
    $env:AGENTIC_SWE_ARCHIVE_URL
} elseif ($ReleaseAsset) {
    "https://github.com/$Repo/releases/download/$Ref/agentic-swe-$Ref.zip"
} else {
    "https://github.com/$Repo/archive/$Ref.zip"
}
$ExpectedSha256 = if ($env:AGENTIC_SWE_SHA256) {
    $env:AGENTIC_SWE_SHA256
} elseif ($Ref -eq $DefaultRef -and $Repo -eq "agentic-swe/agentic-swe" -and -not $env:AGENTIC_SWE_ARCHIVE_URL) {
    $DefaultSha256
} else {
    ""
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Agentic SWE requires Node.js 22.13 or newer: https://nodejs.org/"
}
# PD-48 C1 / package.json engines.node >=22.13 — compare major.minor (no pack lib yet).
$NodeFloorOk = (& node -p 'const[a,b]=process.versions.node.split(".").map(Number);a>22||(a===22&&b>=13)')
if ($NodeFloorOk -ne "true") {
    throw "Agentic SWE requires Node.js 22.13 or newer (found $(& node --version))"
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "npm must be available with Node.js"
}

$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("agentic-swe-" + [guid]::NewGuid())
$Archive = Join-Path $TempRoot "agentic-swe.zip"
$Extracted = Join-Path $TempRoot "extracted"

try {
    New-Item -ItemType Directory -Force -Path $Extracted | Out-Null
    Write-Host "Downloading Agentic SWE ($Ref)..."
    Invoke-WebRequest -Uri $ArchiveUrl -OutFile $Archive
    if ($ExpectedSha256) {
        $ActualSha256 = (Get-FileHash -Algorithm SHA256 -Path $Archive).Hash.ToLowerInvariant()
        if ($ActualSha256 -ne $ExpectedSha256.ToLowerInvariant()) {
            throw "SHA-256 mismatch for $ArchiveUrl`n  expected $($ExpectedSha256.ToLowerInvariant())`n  actual   $ActualSha256"
        }
        Write-Host "Verified SHA-256 $ActualSha256"
    } else {
        if ($Ref -eq "main") {
            Write-Warning "AGENTIC_SWE_REF=main installs unreleased code that has no published checksum"
        }
        Write-Warning "Download not verified; set AGENTIC_SWE_SHA256 to the archive's SHA-256 to check it"
    }
    Expand-Archive -Path $Archive -DestinationPath $Extracted
    $Pack = Get-ChildItem -Path $Extracted -Directory | Select-Object -First 1
    if (-not $Pack -or -not (Test-Path (Join-Path $Pack.FullName "bin\agentic-swe.cjs"))) {
        throw "Downloaded archive is not an Agentic SWE tool release"
    }

    Write-Host "Installing runtime dependencies..."
    & npm install --prefix $Pack.FullName --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }

    New-Item -ItemType Directory -Force -Path (Split-Path $InstallDir), $BinDir | Out-Null
    $Backup = "$InstallDir.previous"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Backup
    if (Test-Path $InstallDir) { Move-Item $InstallDir $Backup }
    try {
        Move-Item $Pack.FullName $InstallDir
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Backup
    } catch {
        if (Test-Path $Backup) { Move-Item $Backup $InstallDir }
        throw
    }

    $Launcher = Join-Path $BinDir "agentic-swe.cmd"
    "@echo off`r`nnode `"$InstallDir\bin\agentic-swe.cjs`" %*`r`n" | Set-Content -Encoding Ascii $Launcher
    Write-Host "Installed: $Launcher"

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $PathEntries = @($UserPath -split ";" | Where-Object { $_ })
    if ($PathEntries -notcontains $BinDir) {
        [Environment]::SetEnvironmentVariable("Path", (($PathEntries + $BinDir) -join ";"), "User")
        Write-Host "Added $BinDir to your user PATH. Open a new terminal before running the tool."
    }
    Write-Host "Next: agentic-swe setup"
} finally {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TempRoot
}
