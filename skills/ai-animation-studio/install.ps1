# AI Animation Studio v1.7 — Smart Installer Bootstrap (Windows PowerShell)
# Safe launcher. Does not elevate privileges or download unverified remote scripts.
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallerJs = Join-Path $ScriptDir 'scripts\installer.js'

if (-not (Test-Path -LiteralPath $InstallerJs)) {
    Write-Error "Installer script not found at: $InstallerJs"
    exit 1
}

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
    Write-Host ""
    Write-Host "AI ANIMATION STUDIO — Smart Installer v1.7"
    Write-Host "Node.js 22 or newer is required to run the Smart Installer."
    Write-Host ""
    Write-Host "Install Node.js 22 LTS from:"
    Write-Host "  https://nodejs.org/"
    Write-Host "Or via winget:"
    Write-Host "  winget install OpenJS.NodeJS.LTS"
    Write-Host ""
    exit 1
}

$NodeMajor = [int](& node -p "Number(process.versions.node.split('.')[0])")
if ($NodeMajor -lt 22) {
    $NodeVer = & node -v
    Write-Host "Found Node.js $NodeVer, but Node.js 22+ is required. Upgrade from https://nodejs.org/." -ForegroundColor Red
    exit 1
}

& node $InstallerJs @args
exit $LASTEXITCODE
