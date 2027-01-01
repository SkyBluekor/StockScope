param(
    [ValidateRange(1024, 65535)][int]$BackendPort = 8000,
    [ValidateRange(1024, 65535)][int]$FrontendPort = 5173,
    [switch]$CheckOnly,
    [string]$IsolatedFrom
)

$ErrorActionPreference = "Stop"

try { chcp.com 65001 | Out-Null } catch {}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    throw "[StockScope] Missing .venv. Run .\setup.ps1 first."
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "[StockScope] Command 'npm' was not found. Install Node.js LTS and restart PowerShell."
}

$python = Join-Path $root ".venv\Scripts\python.exe"
if ($BackendPort -eq $FrontendPort) {
    throw "[StockScope] Backend and frontend must use different ports."
}
if ($IsolatedFrom) {
    # Explicit isolated development mode; never redirect another checkout's DB.
    if ($BackendPort -eq 8000 -or $BackendPort -eq 5173 -or
        $FrontendPort -eq 8000 -or $FrontendPort -eq 5173) {
        throw "[StockScope] Isolated development requires ports other than personal defaults 8000/5173."
    }
    $overrides = @(Get-ChildItem Env: | Where-Object {
        $_.Name -like 'STOCKSCOPE_*' -or $_.Name -in @('PYTHONPATH','PYTHONHOME','VIRTUAL_ENV')
    })
    if ($overrides.Count -gt 0) {
        throw "[StockScope] Isolated development requires a clean shell without inherited StockScope/Python overrides. No values were printed."
    }
    & $python ".\tools\dev\check_isolated_checkout.py" $root $IsolatedFrom
    if ($LASTEXITCODE -ne 0) { throw "[StockScope] Isolated checkout path check failed." }
}

& $python ".\tools\data\restore_recovery.py" --check
if ($LASTEXITCODE -ne 0) {
    throw "[StockScope] Restore interruption guard blocked startup. Resolve the pending restore before starting servers."
}

# A previous uvicorn --reload/frontend process can continue to serve another
# SQLite store. Do not silently start duplicate windows while its port is held.
# In particular, a printed 'started' message must never imply the new backend
# is the one responding on localhost:8000.
if ($env:STOCKSCOPE_SIM_DB) {
    if (-not (Test-Path -LiteralPath $env:STOCKSCOPE_SIM_DB -PathType Leaf)) {
        throw "[StockScope] STOCKSCOPE_SIM_DB does not exist: $env:STOCKSCOPE_SIM_DB"
    }
    Write-Host "[StockScope] Backend simulation DB: $env:STOCKSCOPE_SIM_DB"
} else {
    Write-Host "[StockScope] Backend simulation DB: project default"
}

foreach ($port in @($BackendPort, $FrontendPort)) {
    $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) {
        $ownerIds = ($listeners | Select-Object -ExpandProperty OwningProcess -Unique) -join ", "
        throw "[StockScope] Port $port is already in use (PID: $ownerIds). Stop the existing backend/frontend windows with Ctrl+C before running .\run-dev.ps1. No new servers were started."
    }
}

if ($CheckOnly) {
    Write-Host "STOCKSCOPE_LAUNCH_PREFLIGHT_PASS (no servers started)"
    return
}

# Child-only proxy settings; keep the parent shell and personal defaults intact.
$escapedRoot = $root.Replace("'", "''")
$escapedPython = $python.Replace("'", "''")
$backendCommand = "chcp.com 65001 > `$null; `$env:PYTHONUTF8='1'; `$env:PYTHONIOENCODING='utf-8'; Set-Location '$escapedRoot\backend'; & '$escapedPython' -m uvicorn app.main:app --reload --host 127.0.0.1 --port $BackendPort"
$frontendCommand = "chcp.com 65001 > `$null; `$env:STOCKSCOPE_DEV_BACKEND_PORT='$BackendPort'; Set-Location '$escapedRoot\frontend'; npm run dev -- --port $FrontendPort --strictPort"

Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    $backendCommand
)

Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    $frontendCommand
)

Write-Host "StockScope dev server launches requested (check each console for readiness)." -ForegroundColor Green
Write-Host "Frontend: http://127.0.0.1:${FrontendPort}"
Write-Host "Backend : http://127.0.0.1:${BackendPort}"
Write-Host "Swagger : http://127.0.0.1:${BackendPort}/docs"
