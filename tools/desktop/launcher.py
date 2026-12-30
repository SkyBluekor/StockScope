"""Windows UI for a single supervised StockScope server."""
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sqlite3
import sys
import threading
import tkinter as tk
from tkinter import messagebox

from .settings import ENV, FIELDS, ROOT, SettingsError, configured, save, status
from .server import URL
from . import browser

NATIVE = "--native" in sys.argv
BG, PANEL, FG, MUTED, BLUE = "#101720", "#1c2838", "#f3f7ff", "#aabbd0", "#3968d9"
FONT = "Malgun Gothic"
ERRORS = {
    "PORT": "기존 StockScope 서버를 종료하세요 (5173 또는 8000).",
    "RESTORE": "복구 중이거나 지정한 데이터 파일이 없어요.",
    "ASSETS": "화면 준비 실패 · Node.js와 설치 상태를 확인하세요.",
    "BACKEND": "시작 실패 · .env 설정과 설치 상태를 확인하세요.",
}


def label(parent, text, size=10, color=FG, bold=False):
    return tk.Label(parent, text=text, bg=parent["bg"], fg=color,
                    font=(FONT, size, "bold" if bold else "normal"), anchor="w")


def button(parent, text, command, primary=False):
    return tk.Button(parent, text=text, font=(FONT, 10, "bold"), fg=FG,
                     bg=BLUE if primary else PANEL, activebackground="#315396",
                     activeforeground=FG, disabledforeground="#8290aa", relief="flat",
                     padx=16, pady=8, cursor="hand2", command=command)


def preferences(parent, done):
    try:
        current = status()
    except (SettingsError, OSError, UnicodeError):
        messagebox.showerror("StockScope", ".env 파일과 UTF-8 인코딩을 확인하세요.")
        return
    win = tk.Toplevel(parent, bg=BG)
    win.title("StockScope · API 설정")
    if parent.winfo_viewable():
        win.transient(parent)
    win.resizable(False, False)
    frame = tk.Frame(win, bg=BG, padx=22, pady=16)
    frame.pack()
    label(frame, "API 설정", 15, bold=True).grid(row=0, column=0, sticky="w")
    label(frame, "빈칸은 기존 값 유지 · 이 PC의 .env에 저장", color=MUTED).grid(
        row=1, column=0, columnspan=3, sticky="w", pady=(2, 14))
    inputs = {}
    mode = tk.StringVar(value=current["KIS_ENV"])
    for i, (key, title) in enumerate(FIELDS.items(), 2):
        label(frame, title).grid(row=i, column=0, sticky="w", padx=(0, 12))
        if key == "KIS_ENV":
            choices = tk.Frame(frame, bg=BG)
            choices.grid(row=i, column=1, columnspan=2, sticky="w")
            for value, name in [("virtual", "모의"), ("real", "실전")]:
                tk.Radiobutton(choices, text=name, value=value, variable=mode, font=(FONT, 10),
                               fg=FG, bg=BG, selectcolor=PANEL, activebackground=PANEL,
                               activeforeground=FG).pack(side="left", padx=(0, 8))
            continue
        entry = tk.Entry(frame, show="●", width=24, relief="flat", fg=FG, bg=PANEL,
                         insertbackground=FG, font=(FONT, 10), exportselection=False)
        entry.grid(row=i, column=1, ipady=5, pady=4)
        inputs[key] = entry
        label(frame, "설정됨" if current[key] else "미설정", 9,
              "#62dfc6" if current[key] else MUTED).grid(row=i, column=2, padx=(12, 0))

    def commit():
        changes = {key: e.get().strip() for key, e in inputs.items() if e.get().strip()}
        if mode.get() != current["KIS_ENV"]:
            changes["KIS_ENV"] = mode.get()
        if not changes:
            win.destroy()
            return
        try:
            save(changes)
        except SettingsError as exc:
            messagebox.showerror("저장 확인", str(exc), parent=win)
            return
        except (OSError, UnicodeError):
            messagebox.showerror("저장 실패", ".env 쓰기 권한과 인코딩을 확인하세요.", parent=win)
            return
        win.destroy()
        done()

    actions = tk.Frame(frame, bg=BG)
    actions.grid(row=len(FIELDS)+2, column=0, columnspan=3, sticky="e", pady=(16, 0))
    button(actions, "취소", win.destroy).pack(side="left", padx=8)
    button(actions, "저장 후 접속", commit, True).pack(side="left")
    win.bind("<Escape>", lambda event: win.destroy())
    win.grab_set()
    win.lift()
    win.focus_force()


def spawn(messages):
    child = subprocess.Popen([sys.executable, "-X", "utf8", "-m", "tools.desktop.server"],
        cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def read():
        with child.stdout:
            for line in child.stdout:
                if NATIVE and line.strip() == b"ALERT":
                    print("ALERT", flush=True)
                if line.strip() in [b"BUILD", b"READY", *(b"ERROR "+s.encode() for s in ERRORS)]:
                    messages.put(line.strip().decode())
        messages.put(("EXIT", child.wait()))
    threading.Thread(target=read, daemon=True).start()
    return child


def tray_commands(messages):
    # Commands arrive only on the private pipe from the Windows shell.
    try:
        with os.fdopen(0, "rb", buffering=0, closefd=False) as pipe:
            for line in pipe:
                command = line.decode("ascii", errors="ignore").strip()
                if command in {"open", "options", "settings", "update"}:
                    messages.put(command)
                elif command == "exit":
                    break
    except OSError:
        pass
    messages.put("exit")


class Launcher:
    def __init__(self, root, smoke=False, tray=False):
        root.withdraw()
        self.updating = False
        self.update_window = None
        self.tray = tray
        self.root, self.smoke = root, smoke
        self.child = self.failure = None
        self.code = 21
        self.ready = self.closing = self.restart = self.passed = False
        self.messages = Queue()
        root.title("StockScope Launcher")
        root.configure(bg=BG)
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.dismiss)
        box = tk.Frame(root, padx=24, pady=22, bg=BG)
        box.pack()
        heading = tk.Frame(box, bg=BG)
        heading.pack(anchor="w")
        try:
            self.logo = tk.PhotoImage(file=str(ROOT/"frontend/public/stockscope-icon-light.png"))
            root.iconphoto(True, self.logo)
            self.mini = self.logo.subsample(2)
            tk.Label(heading, image=self.mini, bg=BG).pack(side="left", padx=(0, 8))
        except tk.TclError:
            # A missing application icon must never block access to the portfolio.
            pass
        label(heading, "StockScope", 17, bold=True).pack(side="left")
        self.note = label(box, "기존 .env 설정으로 접속합니다.", color=MUTED)
        self.note.configure(width=45, wraplength=400)
        self.note.pack(anchor="w", pady=(14, 8))
        self.choices = browser.installed()
        initial, app = browser.load(self.choices)
        self.selection = tk.StringVar(value=initial)
        self.app = tk.BooleanVar(value=app)
        selector = tk.OptionMenu(box, self.selection, browser.DEFAULT, *self.choices,
                                 command=self.select_browser)
        selector.config(bg=PANEL, fg=FG, activebackground=BLUE, activeforeground=FG,
                        relief="flat", highlightthickness=0, font=(FONT, 10), anchor="w")
        selector.pack(fill="x", pady=(4, 8))
        mode_row = tk.Frame(box, bg=BG)
        mode_row.pack(fill="x")
        self.app_toggle = tk.Checkbutton(mode_row, text="앱 창으로 열기", variable=self.app,
                       command=self.remember, font=(FONT, 10),
                       fg=FG, bg=BG, selectcolor=PANEL, activebackground=BG,
                       activeforeground=FG)
        self.select_browser(initial, persist=False)
        actions = tk.Frame(box, bg=BG)
        actions.pack(fill="x")
        self.settings = button(actions, "API 설정", lambda: preferences(root, self.apply))
        self.settings.pack(side="left")
        button(actions, "종료", self.close).pack(side="right")
        self.connect = button(actions, "접속", self.open, True)
        self.connect.pack(side="right", padx=8)
        label(box, "설정 변경과 종료는 작업 표시줄의 StockScope 아이콘에서 할 수 있어요." if tray else "종료하면 시세와 알림도 중지돼요.", 9, MUTED).pack(anchor="w", pady=(16, 0))
        root.after(100, self.poll)
        if tray:
            threading.Thread(target=tray_commands, args=(self.messages,), daemon=True).start()

    def start(self, path=ENV):
        try:
            direct = configured(path)
        except (OSError, SettingsError, UnicodeError):
            self.note.config(text=".env 파일과 UTF-8 인코딩을 확인하세요.")
            self.root.deiconify()
            return
        if direct:
            self.root.withdraw()
            self.open()
        elif NATIVE and not self.smoke:
            self.root.withdraw()
            preferences(self.root, self.apply)
            form = self.root.grab_current()
            if form:
                form.bind("<Destroy>", lambda e: self.root.after_idle(self.cancel_setup) if e.widget == form else None)
        else:
            self.note.config(text="API 설정에서 사용할 키를 등록하세요.")
            self.root.deiconify()

    def cancel_setup(self):
        if not self.child and not self.closing:
            self.close()

    def select_browser(self, name, persist=True):
        if name in (browser.DEFAULT, "Firefox"):
            self.app.set(False)
            self.app_toggle.pack_forget()
        else:
            self.app_toggle.pack(anchor="w", pady=(0, 8))
        if persist:
            self.remember()

    def remember(self):
        try:
            browser.save(self.selection.get(), self.app.get())
        except OSError:
            self.note.config(text="브라우저 설정을 저장하지 못했어요.")

    def dismiss(self):
        if self.tray and self.child:
            self.root.withdraw()
        else:
            self.close()

    def command(self, event):
        if event == "exit":
            self.close()
            return
        if self.closing:
            return
        form = self.root.grab_current()
        if form is not None:
            form.lift()
            form.focus_force()
        elif event == "open" and self.ready:
            self.open()
        elif event == "settings" and (not self.child or self.ready):
            preferences(self.root, self.apply)
        elif event != "open" or not self.child:
            self.root.deiconify()
            self.root.lift()
            self.root.focus_force()

    def open(self):
        if self.ready:
            try:
                if NATIVE:
                    self.root.withdraw()
                    print("READY", flush=True)
                    return
                browser.display(URL, self.selection.get(), self.app.get(), self.choices)
                if self.tray:
                    self.root.withdraw()
                else:
                    self.root.iconify()
            except OSError:
                self.root.deiconify()
                self.note.config(text="브라우저에서 " + URL + " 을 열어 주세요.")
        elif not self.child and not self.closing:
            self.failure = None
            self.note.config(text="StockScope 시작 중…")
            self.connect.config(state="disabled")
            self.settings.config(state="disabled")
            try:
                self.child = spawn(self.messages)
            except OSError:
                self.stopped()

    def stop(self):
        self.ready = False
        self.connect.config(state="disabled")
        self.settings.config(state="disabled")
        self.note.config(text="서버를 안전하게 종료하는 중…")
        self.child.stdin.close()

    def apply(self):
        if self.tray:
            self.root.withdraw()
        if self.child:
            self.restart = True
            self.stop()
        else:
            self.open()

    def close(self):
        self.closing = True
        if self.child:
            self.stop()
        else:
            self.root.destroy()

    def stopped(self):
        self.child = None
        self.ready = False
        if self.closing or self.smoke:
            self.root.destroy()
        elif self.restart:
            self.restart = False
            self.open()
        else:
            self.root.deiconify()
            self.note.config(text=self.failure or ERRORS["BACKEND"], fg="#f4bc79")
            self.settings.config(state="normal")
            self.connect.config(text="다시 접속", state="normal")

    def update(self, release=None):
        from .update import request
        self.updating = True
        if self.update_window is None:
            self.update_window = tk.Toplevel(self.root)
            self.update_window.title("StockScope 업데이트")
            self.update_window.resizable(False, False)
            self.update_window.attributes("-topmost", True)
            self.update_window.protocol("WM_DELETE_WINDOW", self.update_window.withdraw)
            self.update_label = tk.Label(self.update_window, padx=30, pady=24)
            self.update_label.pack()
        self.update_label.config(text="설치 파일 다운로드 및 검증 중…" if release else "새 버전 확인 중…")
        self.update_window.deiconify()
        self.update_window.lift()
        folder = Path(os.environ["LOCALAPPDATA"]) / "StockScope" / "Updates"
        threading.Thread(target=request, args=(self.messages, folder, release), daemon=True).start()

    def poll(self):
        self.root.after(100, self.poll)
        if self.tray and self.root.state() == "iconic":
            self.root.withdraw()
        try:
            event = self.messages.get_nowait()
        except Empty:
            return
        if event == "update":
            if not self.updating and not self.closing:
                self.update()
            elif self.update_window is not None:
                self.update_window.deiconify()
                self.update_window.lift()
        elif isinstance(event, tuple) and event[0] in ("VERSION", "INSTALL", "UPDATE_FAILED"):
            self.updating = False
            if self.closing:
                return
            parent = self.update_window or self.root
            if self.update_window is not None:
                self.update_window.deiconify()
                self.update_window.lift()
            install = False
            if event[0] == "UPDATE_FAILED":
                messagebox.showerror("StockScope", (event[1] or "업데이트 실패") + "\n현재 버전 유지", parent=parent)
            elif event[0] == "INSTALL":
                print("INSTALL " + event[1], flush=True)
                install = True
            elif not event[1]:
                messagebox.showinfo("StockScope", "최신 정식 버전입니다.", parent=parent)
            elif messagebox.askyesno("StockScope", event[1][0] + " 다운로드 후 앱을 종료하고 설치할까요?", parent=parent):
                self.update(event[1])
                return
            if self.update_window is not None:
                self.update_window.destroy()
                self.update_window = None
            if install:
                self.close()
        elif event in ("open", "options", "settings", "exit"):
            self.command(event)
        elif isinstance(event, tuple):
            if event[1] and self.passed:
                self.code = 29
            self.passed = self.passed and event[1] == 0
            self.stopped()
        elif not self.closing and not self.restart:
            if event.startswith("ERROR "):
                self.code = 22 + list(ERRORS).index(event.split()[1])
                self.failure = ERRORS[event.split()[1]]
            elif event == "BUILD":
                self.note.config(text="업데이트된 화면을 준비하는 중…")
            elif event == "READY" and self.child.poll() is None:
                self.ready = True
                self.note.config(text="● 서버 실행 중  ·  " + URL, fg="#62dfc6")
                self.connect.config(text="다시 열기", state="normal")
                self.settings.config(state="normal")
                if self.smoke:
                    if self.root.state() != "withdrawn":
                        self.code = 31
                        self.close()
                        return
                    self.code = 26
                    import httpx
                    try:
                        with httpx.Client(base_url=URL, trust_env=False) as client:
                            self.passed = (client.get("/api/health").json()["status"] == "ok"
                                           and "StockScope" in client.get("/").text)
                    finally:
                        if NATIVE and self.passed:
                            self.open()
                        else:
                            self.close()
                else:
                    self.open()


if __name__ == "__main__":
    if os.name == "nt":
        # A venv may not have its own Tcl tree. Use the matching base Python.
        for lib, version in (("tcl", tk.TclVersion), ("tk", tk.TkVersion)):
            folder = Path(sys.base_prefix) / "tcl" / (lib + str(version))
            if folder.is_dir():
                os.environ[lib.upper() + "_LIBRARY"] = str(folder)
    root = tk.Tk()
    root.withdraw()
    if NATIVE and (ROOT / "runtime/python.exe").exists():
        from tools.data.bootstrap_runtime import bootstrap_runtime, _domain_paths, RuntimeLocations
        if not any(path.exists() for path in _domain_paths(RuntimeLocations.current()).values()):
            if (not ENV.exists() and not (ROOT / "backend/runtime").exists() and "--smoke" not in sys.argv
                    and messagebox.askyesno("StockScope", "이전 버전의 API 설정과 기록을 복사할까요?\n기존 프로그램을 종료한 뒤 StockScope 폴더를 선택하세요.")):
                from tkinter import filedialog
                from .transfer import import_checkout
                selected = filedialog.askdirectory(initialdir=r"C:\Projects" if Path(r"C:\Projects").exists() else str(Path.home()))
                if not selected:
                    raise SystemExit(0)
                try:
                    import_checkout(Path(selected), ROOT)
                except (OSError, ValueError, sqlite3.Error):
                    messagebox.showerror("StockScope", "이전 폴더와 저장 공간을 확인하세요. 원본은 유지됩니다.")
                    raise SystemExit(1)
            bootstrap_runtime()
        import shutil
        target = ROOT / "backend/runtime/baseline"
        target.mkdir(parents=True, exist_ok=True)
        for manifest in (ROOT / "baseline").glob("scanner-production-baseline_*.json"):
            if not (target / manifest.name).exists():
                shutil.copyfile(manifest, target / manifest.name)
    ui = Launcher(root, "--smoke" in sys.argv, "--tray" in sys.argv)
    if ui.smoke:
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as folder:
            fixture = Path(folder) / ".env"
            fixture.write_text("KIS_ENV=virtual\nKRX_API_KEY=\n", encoding="utf-8")
            ui.start(fixture)
            root.update_idletasks()
            if root.state() == "withdrawn":
                raise SystemExit(32)
            ui.command("settings")
            form = root.grab_current()
            if form is None:
                raise SystemExit(30)
            form.destroy()
            fixture.write_text("KRX_API_KEY=local-test\n", encoding="utf-8")
            ui.start(fixture)
            root.update_idletasks()
            if root.state() != "withdrawn":
                raise SystemExit(31)
            ui.command("options")
            root.update_idletasks()
            if root.state() == "withdrawn":
                raise SystemExit(33)
            if ui.tray:
                root.iconify()
                settled = tk.BooleanVar(value=False)
                root.after(350, lambda: settled.set(True))
                root.wait_variable(settled)
                if root.state() != "withdrawn":
                    raise SystemExit(34)
            else:
                root.withdraw()
    else:
        ui.start()
    root.mainloop()
    if ui.smoke and not ui.passed:
        raise SystemExit(ui.code)
