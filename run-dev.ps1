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
    $isolationCheck = @'
from pathlib import Path
import os
import sys

root, personal = (Path(p).resolve(strict=True) for p in sys.argv[1:])
if not personal.is_dir() or not (personal / "backend").is_dir():
    raise SystemExit("Personal checkout is not a StockScope directory")
if root == personal or root.is_relative_to(personal) or personal.is_relative_to(root):
    raise SystemExit("Development and personal checkouts must be separate directories")
# Reject redirected runtime/config files and hard-linked regular files.
# This is a local path guard, not a sandbox or network access policy.
for target in (root / "backend" / "runtime", root / ".env"):
    pending = [target]
    while pending:
        path = pending.pop()
        if path.is_symlink() or (path.exists() and path.resolve() != path):
            raise SystemExit("Development runtime/config contains a redirected path")
        if not path.exists():
            continue
        if not path.resolve().is_relative_to(root):
            raise SystemExit("Development runtime/config escapes checkout")
        if path.is_dir():
            pending.extend(path.iterdir())
        elif path.is_file() and path.stat().st_nlink > 1:
            raise SystemExit("Development runtime/config contains a hard-linked file")
print("ISOLATED_CHECKOUT_PATHS_VERIFIED")
'@
    $isolationCheck | & $python - $root $IsolatedFrom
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
