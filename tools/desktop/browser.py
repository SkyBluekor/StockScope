"""Choose a browser without reading browsing history or changing Windows defaults."""
import os
from pathlib import Path
import subprocess

PREF = Path(os.getenv("LOCALAPPDATA") or Path.home()) / "StockScope" / "window-mode"
DEFAULT = "Windows 기본 브라우저"
BROWSERS = {
    "Chrome": "Google/Chrome/Application/chrome.exe",
    "네이버 웨일": "Naver/Naver Whale/Application/whale.exe",
    "Firefox": "Mozilla Firefox/firefox.exe",
    "Brave": "BraveSoftware/Brave-Browser/Application/brave.exe",
    "Edge": "Microsoft/Edge/Application/msedge.exe",
    "Vivaldi": "Vivaldi/Application/vivaldi.exe",
}


def installed():
    result = {}
    for name, relative in BROWSERS.items():
        for env in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            base = os.getenv(env)
            if base and (Path(base) / relative).is_file():
                result[name] = Path(base) / relative
                break
    return result


def load(choices, path=PREF):
    # Legacy "app" was the old automatic Edge choice. Require explicit opt-in.
    try:
        browser, _, mode = path.read_text(encoding="utf-8").strip().partition("|")
    except (OSError, UnicodeError):
        return DEFAULT, False
    if browser not in choices:
        return DEFAULT, False
    return browser, mode == "app" and browser != "Firefox"


def save(name, app, path=PREF):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(name + ("|app" if app else "|browser"), encoding="utf-8")


def display(url, name, app, choices):
    executable = choices.get(name)
    if executable:
        argument = "--app=" + url if app and name != "Firefox" else url
        try:
            subprocess.Popen([str(executable), argument])
            return
        except OSError:
            pass
    os.startfile(url)
