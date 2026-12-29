using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyInformationalVersion("0.6.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.6.0.0")]
static class Launcher {
    static string install;
    static void InstallVerified() {
        string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StockScope", "Updates", "StockScopeSetup.exe");
        using (var stream = File.OpenRead(path))
        using (var hash = System.Security.Cryptography.SHA256.Create()) {
            if (!String.Equals(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", ""), install,
                StringComparison.OrdinalIgnoreCase)) throw new IOException();
            Process.Start(path, "/SILENT /NORESTART");
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    static string Shortcut() {
        try {
            string exe = Application.ExecutablePath;
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            if (String.IsNullOrEmpty(desktop)) return null;
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            foreach (string name in new[] { "StockScope.lnk", "StockScope (local).lnk" }) {
                string path = Path.Combine(desktop, name);
                dynamic link = shell.CreateShortcut(path);
                // Leave unrelated shortcuts with the same name untouched.
                if (File.Exists(path)) {
                    if (!String.Equals((string)link.TargetPath, exe, StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (String.Equals((string)link.WorkingDirectory, Path.GetDirectoryName(exe),
                            StringComparison.OrdinalIgnoreCase) && String.IsNullOrEmpty((string)link.Arguments))
                        return path;
                }
                link.Arguments = "";
                link.TargetPath = exe;
                link.WorkingDirectory = Path.GetDirectoryName(exe);
                link.IconLocation = exe + ",0";
                link.Description = "StockScope";
                link.Save();
                return File.Exists(path) ? path : null;
            }
        } catch (Exception) {}
        return null;
    }

    static void RevealShortcut() {
        string path = Shortcut();
        if (path != null) {
            try {
                Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                    "explorer.exe"), "/select,\"" + path + "\"");
                return;
            } catch (Exception) {}
        }
        MessageBox.Show(path ?? "바탕화면 바로가기를 만들지 못했어요. 바탕화면 폴더 권한과 기존 바로가기를 확인하세요.", "StockScope");
    }

    static void Send(Process proc, string action) {
        try {
            if (!proc.HasExited) {
                proc.StandardInput.WriteLine(action);
                proc.StandardInput.Flush();
            }
        } catch (IOException) {}
    }

    static int Supervise(Process proc, EventWaitHandle reopen, bool check) {
        using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
        using (var tray = new NotifyIcon())
        using (var menu = new ContextMenuStrip())
        using (var timer = new System.Windows.Forms.Timer()) {
            tray.Text = "StockScope";
            tray.Icon = icon ?? SystemIcons.Application;
            using (var window = new StockWindow(action => Send(proc, action),tray,check)) {
            int ready = 0, alert = 0;
            proc.OutputDataReceived += (s,e) => { if (e.Data == "ALERT") Interlocked.Exchange(ref alert,1);
                if (e.Data == "READY") Interlocked.Exchange(ref ready,1);
                if (!check && e.Data != null && e.Data.StartsWith("INSTALL ")) install = e.Data.Substring(8); };
            proc.BeginOutputReadLine();
            menu.Items.Add("StockScope 열기", null, delegate { window.Reveal(); });
            menu.Items.Add("API 설정", null, delegate { Send(proc, "settings"); });
            menu.Items.Add("종료 선택 초기화", null, delegate { window.ResetChoice(); });
            menu.Items.Add("업데이트 확인 · " + Application.ProductVersion, null, delegate { Send(proc, "update"); });
            menu.Items.Add("바탕화면 바로가기 찾기", null, delegate { RevealShortcut(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("종료", null, delegate { window.Quit(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { window.Reveal(); };
            tray.BalloonTipClicked += delegate { window.Reveal(); };
            tray.Visible = true;
            timer.Interval = 200;
            timer.Tick += delegate {
                if (proc.HasExited) Application.ExitThread();
                else if (Interlocked.Exchange(ref ready,0) == 1) window.Ready();
                else if (Interlocked.Exchange(ref alert,0) == 1)
                    tray.ShowBalloonTip(4000,"StockScope","가격 조건 도달 · 내 종목에서 대응을 확인하세요.", ToolTipIcon.Info);
                else if (reopen.WaitOne(0)) window.Reveal();
            };
            timer.Start();
            Application.Run();
            tray.Visible = false;
            return proc.ExitCode != 0 ? proc.ExitCode : window.Result;
            }
        }
    }

    [STAThread]
    static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--shortcut") return Shortcut() == null ? 12 : 0;
        bool check = args.Length == 1 && args[0] == "--smoke";
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
        Application.EnableVisualStyles();
        bool first;
        using (var reopen = new EventWaitHandle(false, EventResetMode.AutoReset,
                    @"Local\StockScopeOpen_v2", out first)) {
            if (!first) {
                if (!check) reopen.Set();
                return check ? 10 : 0;
            }
            // Also handle a directly downloaded executable or a missing shortcut.
            if (Shortcut() == null && check) return 12;
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string python = Path.Combine(root, @"runtime\python.exe");
            if (!File.Exists(python)) python = Path.Combine(root, @".venv\Scripts\python.exe");
            try {
                var info = new ProcessStartInfo(python, "-X utf8 -m tools.desktop.launcher --tray --native" + (check ? " --smoke" : ""));
                info.WorkingDirectory = root;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardInput = true;
                info.RedirectStandardOutput = true;
                info.EnvironmentVariables.Remove("PYTHONHOME");
                info.EnvironmentVariables.Remove("PYTHONPATH");
                using (var proc = Process.Start(info)) {
                    int result = Supervise(proc, reopen, check);
                    proc.WaitForExit();
                    if (result == 0 && install != null) InstallVerified();
                    if (check || result == 0) return result;
                }
            } catch (Exception) {}
            if (!check) MessageBox.Show("앱 초기화 실패 · 설치 파일과 WebView2 Runtime을 확인하세요.", "StockScope");
            return 11;
        }
    }
}
