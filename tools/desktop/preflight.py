"""Installer transaction check. Do not open the user's databases or read credentials."""
import sys
from pathlib import Path
from .server import prepare_ui
import tkinter
import httpx
import fastapi
import ctypes

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'backend'))
from app.holdings import plan_review

if not prepare_ui().is_dir():
    raise RuntimeError("UI missing")
version = ctypes.c_wchar_p()
if ctypes.WinDLL(str(root / 'WebView2Loader.dll')).GetAvailableCoreWebView2BrowserVersionString(None, ctypes.byref(version)) != 0 or not version.value:
    raise RuntimeError("WebView2 Runtime missing")
