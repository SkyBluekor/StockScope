"""Windows UI for a single supervised StockScope server."""
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
import threading
import tkinter as tk
from tkinter import messagebox

from .settings import ENV, FIELDS, ROOT, SettingsError, save, status
from .server import URL

PREF = Path(os.getenv("LOCALAPPDATA") or Path.home()) / "StockScope" / "window-mode"

def app_mode():
    try:
        return PREF.read_text(encoding="ascii") != "browser"
    except (OSError, UnicodeError):
        return True


BG, PANEL, FG, MUTED, BLUE = "#101720", "#1c2838", "#f3f7ff", "#aabbd0", "#3968d9"
FONT = "Malgun Gothic"
ERRORS = {
    "PORT": "기존 StockScope 서버를 종료하세요 (5173 또는 8000).",
    "RESTORE": "복구 중이거나 지정한 데이터 파일이 없어요.",
    "ASSETS": "화면 준비 실패 · Node.js와 설치 상태를 확인하세요.",
    "BACKEND": "시작 실패 · .env 설정과 설치 상태를 확인하세요.",
}


def display(url, app_mode):
    if app_mode:
        for base in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
            if not os.environ.get(base):
                continue
            edge = Path(os.environ[base]) / "Microsoft/Edge/Application/msedge.exe"
            if edge.is_file():
                try:
                    subprocess.Popen([str(edge), "--app=" + url])
                    return
                except OSError:
                    continue
    os.startfile(url)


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


def spawn(messages):
    child = subprocess.Popen([sys.executable, "-X", "utf8", "-m", "tools.desktop.server"],
        cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def read():
        with child.stdout:
            for line in child.stdout:
                if line.strip() in [b"BUILD", b"READY", *(b"ERROR "+s.encode() for s in ERRORS)]:
                    messages.put(line.strip().decode())
        messages.put(("EXIT", child.wait()))
    threading.Thread(target=read, daemon=True).start()
    return child


class Launcher:
    def __init__(self, root, smoke=False):
        self.root, self.smoke = root, smoke
        self.child = self.failure = None
        self.code = 21
        self.ready = self.closing = self.restart = self.passed = False
        self.messages = Queue()
        root.title("StockScope Launcher")
        root.configure(bg=BG)
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.close)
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
        self.app = tk.BooleanVar(value=app_mode())
        tk.Checkbutton(box, text="앱 창으로 열기", variable=self.app, font=(FONT, 10),
                       fg=FG, bg=BG, selectcolor=PANEL, activebackground=BG,
                       activeforeground=FG).pack(anchor="w", pady=(0, 14))
        actions = tk.Frame(box, bg=BG)
        actions.pack(fill="x")
        self.settings = button(actions, "API 설정", lambda: preferences(root, self.apply))
        self.settings.pack(side="left")
        button(actions, "종료", self.close).pack(side="right")
        self.connect = button(actions, "접속", self.open, True)
        self.connect.pack(side="right", padx=8)
        label(box, "실행 창을 종료하면 시세와 알림도 중지돼요.", 9, MUTED).pack(anchor="w", pady=(16, 0))
        root.after(100, self.poll)
        if smoke or ENV.is_file():
            root.after_idle(self.open)
        else:
            self.note.config(text="API 설정을 추가하거나 바로 접속하세요.")

    def open(self):
        if self.ready:
            try:
                if app_mode() != self.app.get():
                    try:
                        PREF.parent.mkdir(parents=True, exist_ok=True)
                        PREF.write_text("app" if self.app.get() else "browser", encoding="ascii")
                    except OSError:
                        pass
                display(URL, self.app.get())
                self.root.iconify()
            except OSError:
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

    def poll(self):
        self.root.after(100, self.poll)
        try:
            event = self.messages.get_nowait()
        except Empty:
            return
        if isinstance(event, tuple):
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
                    self.code = 26
                    import httpx
                    try:
                        with httpx.Client(base_url=URL, trust_env=False) as client:
                            self.passed = (client.get("/api/health").json()["status"] == "ok"
                                           and "StockScope" in client.get("/").text)
                    finally:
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
    ui = Launcher(root, "--smoke" in sys.argv)
    if ui.smoke:
        preferences(root, lambda: None)
        form = root.grab_current()
        if form is None:
            raise SystemExit(30)
        form.destroy()
    root.mainloop()
    if ui.smoke and not ui.passed:
        raise SystemExit(ui.code)
