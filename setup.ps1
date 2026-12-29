param(
    [switch]$RecreateVenv
)

$ErrorActionPreference = "Stop"

try { chcp.com 65001 | Out-Null } catch {}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

function Require-Command {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$InstallHint
    )

    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "[StockScope] Command '$Name' was not found. $InstallHint"
    }
}

function Assert-LastExitCode {
    param([Parameter(Mandatory = $true)][string]$Step)
    if ($LASTEXITCODE -ne 0) {
        throw "[StockScope] $Step failed (exit code: $LASTEXITCODE)"
    }
}

function Find-SupportedPython {
    $candidates = Get-Command python, python3, py -CommandType Application -All -ErrorAction SilentlyContinue
    foreach ($candidate in $candidates) {
        $launcherArgs = @()
        if ($candidate.Name -eq 'py.exe') {
            $launcherArgs += '-3'
        }
        try {
            $executable = & $candidate.Path @launcherArgs -c 'import sys; print(sys.executable) if sys.version_info >= (3, 11) else sys.exit(1)' 2>$null
            if ($LASTEXITCODE -eq 0 -and $executable -is [string] -and (Test-Path -LiteralPath $executable -PathType Leaf)) {
                return $executable
            }
        }
        catch {
            # A Windows app execution alias can exist without a usable Python.
            continue
        }
    }
    throw "[StockScope] A working installation of Python 3.11 or newer is required. Install Python and reopen PowerShell."
}

function Remove-StockScopeVenv {
    if (Test-Path ".venv") {
        Write-Host "[StockScope] Removing existing .venv..." -ForegroundColor Yellow
        Remove-Item ".venv" -Recurse -Force
    }
}

Write-Host "[StockScope] Checking prerequisites..." -ForegroundColor Cyan
$systemPython = Find-SupportedPython
Require-Command "node" "Install Node.js LTS: winget install OpenJS.NodeJS.LTS"
Require-Command "npm" "Install Node.js LTS, then fully restart PowerShell."

$pythonVersion = (& $systemPython --version 2>&1)
Assert-LastExitCode "Python version check"
$nodeVersion = (& node --version 2>&1)
Assert-LastExitCode "Node.js version check"
$npmVersion = (& npm --version 2>&1)
Assert-LastExitCode "npm version check"

$systemPythonMajorMinor = (& $systemPython -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>&1)
Assert-LastExitCode "Python major/minor version check"

Write-Host "  Python: $pythonVersion"
Write-Host "  Node  : $nodeVersion"
Write-Host "  npm   : $npmVersion"

$venvPython = Join-Path $root ".venv\Scripts\python.exe"

if ($RecreateVenv) {
    Remove-StockScopeVenv
}
elseif (Test-Path $venvPython) {
    $venvPythonMajorMinor = (& $venvPython -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>&1)
    if ($LASTEXITCODE -ne 0 -or $venvPythonMajorMinor -ne $systemPythonMajorMinor) {
        Write-Host "[StockScope] Existing .venv uses a different or broken Python runtime." -ForegroundColor Yellow
        Write-Host "  System Python: $systemPythonMajorMinor"
        Write-Host "  .venv Python : $venvPythonMajorMinor"
        Remove-StockScopeVenv
    }
}
elseif (Test-Path ".venv") {
    Write-Host "[StockScope] Existing .venv is incomplete. Recreating it..." -ForegroundColor Yellow
    Remove-StockScopeVenv
}

Write-Host "[StockScope] Setting up backend..." -ForegroundColor Cyan
if (-not (Test-Path $venvPython)) {
    Write-Host "[StockScope] Creating .venv with Python $systemPythonMajorMinor..." -ForegroundColor DarkCyan
    & $systemPython -m venv .venv
    Assert-LastExitCode "virtual environment creation"
}

$python = $venvPython

$venvVersion = (& $python --version 2>&1)
Assert-LastExitCode "virtual environment Python version check"
Write-Host "  .venv: $venvVersion"

& $python -m pip install --upgrade pip
Assert-LastExitCode "pip upgrade"
& $python -m pip install -e ".\backend[dev]"
Assert-LastExitCode "backend dependency install"

Write-Host "[StockScope] Backend versions..." -ForegroundColor DarkCyan
& $python -c "import fastapi, starlette, tzdata; print('  FastAPI:', fastapi.__version__); print('  Starlette:', starlette.__version__); print('  tzdata:', tzdata.__version__)"
Assert-LastExitCode "backend version check"

& $python -c "import fastapi, app.main; print('  Backend import: PASS')"
Assert-LastExitCode "backend import smoke check"

Write-Host "[StockScope] Setting up frontend..." -ForegroundColor Cyan
Push-Location frontend
try {
    if (Test-Path "package-lock.json") {
        & npm ci
        Assert-LastExitCode "npm ci"
    }
    else {
        & npm install
        Assert-LastExitCode "npm install"
    }

    & npm run build
    Assert-LastExitCode "frontend build"
}
finally {
    Pop-Location
}

if (-not (Test-Path ".env") -and (Test-Path ".env.example")) {
    Write-Host "[StockScope] Creating local .env from .env.example..." -ForegroundColor Cyan
    Copy-Item ".env.example" ".env"
    Write-Host "  API keys remain blank until you add the providers you use."
}
elseif (Test-Path ".env") {
    Write-Host "[StockScope] Existing .env preserved." -ForegroundColor DarkCyan
}

Write-Host "[StockScope] Preparing fresh-compatible runtime..." -ForegroundColor Cyan
& $python ".\tools\data\bootstrap_runtime.py"
Assert-LastExitCode "runtime bootstrap"

Write-Host "[StockScope] Read-only runtime doctor..." -ForegroundColor Cyan
& $python ".\tools\data\doctor.py"
Assert-LastExitCode "runtime doctor"

Write-Host ""
Write-Host "[StockScope] Setup complete." -ForegroundColor Green
Write-Host "Google Drive is not required for a new project."
Write-Host "If API settings are still blank, edit .env before using provider-dependent features."
& "$root\StockScope-Start.cmd" --build
if ($LASTEXITCODE -eq 0) {
    Write-Host "Double-click StockScope.exe to launch the app." -ForegroundColor Green
} else {
    Write-Warning "Desktop launcher not built. StockScope-Start.cmd can rebuild it later."
}
Write-Host "Run .\run-dev.ps1 and open http://127.0.0.1:5173"
Write-Host "Manual .venv activation is optional; run-dev.ps1 uses .venv directly."
Write-Host "P4 research: optional Shadow journal is not created automatically."
Write-Host 'Read-only research check: .\.venv\Scripts\python.exe .\tools\data\doctor.py --research-only'
Write-Host "Include any existing Shadow journal and research reports explicitly in backups."
