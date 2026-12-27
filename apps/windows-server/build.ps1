# Build the PerioChart standalone Windows installer.
#
#   .\apps\windows-server\build.ps1                 # everything
#   .\apps\windows-server\build.ps1 -Phase stage    # frontends + exe + staging
#   .\apps\windows-server\build.ps1 -Phase installer
#
# Prerequisites: Node 22 + pnpm 10, Python 3.12, Inno Setup 6 (ISCC.exe).
# Output: dist\installer\PerioChart-Server-Setup-<version>.exe (+ .sha256)
param(
    [ValidateSet("all", "stage", "installer")]
    [string]$Phase = "all",
    [string]$Version = "0.1.0",
    [switch]$SkipFrontend
)
$ErrorActionPreference = "Stop"
$Repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Stage = Join-Path $Repo "dist\windows-stage"
$WinSwVersion = "v2.15.0"
$WinSwUrl = "https://github.com/winsw/winsw/releases/download/$WinSwVersion/WinSW-x64.exe"
$WinSwSha256 = "224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a"

function Invoke-Checked([string]$File, [string[]]$Arguments, [string]$WorkDir = $Repo) {
    Push-Location $WorkDir
    try {
        & $File @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed ($LASTEXITCODE)" }
    } finally { Pop-Location }
}

if ($Phase -in @("all", "stage")) {
    if (-not $SkipFrontend) {
        Invoke-Checked "pnpm" @("install", "--frozen-lockfile")
        Invoke-Checked "pnpm" @("--filter", "@kqstone/perio-chart-website", "run", "build")
        $env:VITE_BASE = "/app/"
        try {
            Invoke-Checked "pnpm" @("--filter", "@kqstone/perio-chart-web", "run", "build")
        } finally { Remove-Item Env:VITE_BASE -ErrorAction SilentlyContinue }
    }

    $Venv = Join-Path $Repo "dist\build-venv"
    if (-not (Test-Path (Join-Path $Venv "Scripts\python.exe"))) {
        Invoke-Checked "python" @("-m", "venv", $Venv)
    }
    $Py = Join-Path $Venv "Scripts\python.exe"
    Invoke-Checked $Py @("-m", "pip", "install", "--upgrade", "pip")
    # Runtime deps from apps/api/pyproject.toml (no dev group) + PyInstaller.
    Invoke-Checked $Py @("-m", "pip", "install", (Join-Path $Repo "apps\api"), "pyinstaller>=6.10", "pywebview>=5", "pystray>=0.19", "Pillow")
    Invoke-Checked $Py @("-m", "PyInstaller", "--noconfirm",
        "--distpath", (Join-Path $Repo "dist"),
        "--workpath", (Join-Path $Repo "dist\build"),
        (Join-Path $PSScriptRoot "perio-server.spec"))

    if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
    New-Item -ItemType Directory -Force $Stage | Out-Null
    Invoke-Checked $Py @("-m", "PyInstaller", "--noconfirm",
        "--distpath", (Join-Path $Repo "dist"),
        "--workpath", (Join-Path $Repo "dist\build-manager"),
        (Join-Path $PSScriptRoot "perio-manager.spec"))
    Copy-Item (Join-Path $Repo "dist\PerioChartServer") (Join-Path $Stage "PerioChartServer") -Recurse
    Copy-Item (Join-Path $Repo "dist\PerioChartManager") (Join-Path $Stage "PerioChartManager") -Recurse
    Copy-Item (Join-Path $PSScriptRoot "PerioChartService.xml") $Stage
    Copy-Item (Join-Path $PSScriptRoot "example.env") $Stage

    $WinSwExe = Join-Path $Stage "PerioChartService.exe"
    Invoke-WebRequest -Uri $WinSwUrl -OutFile $WinSwExe
    $Hash = (Get-FileHash $WinSwExe -Algorithm SHA256).Hash.ToLower()
    if ($Hash -ne $WinSwSha256) {
        throw "WinSW SHA256 mismatch: got $Hash want $WinSwSha256"
    }
    Write-Host "Staged: $Stage (WinSW $WinSwVersion verified)"
}

if ($Phase -in @("all", "installer")) {
    $Iscc = Get-Command "ISCC.exe" -ErrorAction SilentlyContinue
    if (-not $Iscc) {
        foreach ($Candidate in @(
            "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
            "$env:ProgramFiles\Inno Setup 6\ISCC.exe")) {
            if (Test-Path $Candidate) { $Iscc = $Candidate; break }
        }
    }
    if (-not $Iscc) { throw "ISCC.exe not found; install Inno Setup 6" }
    Invoke-Checked $Iscc @("/DAppVersion=$Version", (Join-Path $PSScriptRoot "installer.iss"))
    $Setup = Join-Path $Repo "dist\installer\PerioChart-Server-Setup-$Version.exe"
    $Hash = (Get-FileHash $Setup -Algorithm SHA256).Hash.ToLower()
    "$Hash  $(Split-Path $Setup -Leaf)" |
        Set-Content "$Setup.sha256" -Encoding ascii
    Write-Host "Installer: $Setup"
    Write-Host "SHA256: $Hash"
}
