using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

static class Launcher {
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

    static int Supervise(Process proc, EventWaitHandle reopen) {
        using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
        using (var tray = new NotifyIcon())
        using (var menu = new ContextMenuStrip())
        using (var timer = new System.Windows.Forms.Timer()) {
            tray.Text = "StockScope";
            tray.Icon = icon ?? SystemIcons.Application;
            menu.Items.Add("StockScope 열기", null, delegate { Send(proc, "open"); });
            menu.Items.Add("API 설정", null, delegate { Send(proc, "settings"); });
            menu.Items.Add("브라우저 설정", null, delegate { Send(proc, "options"); });
            menu.Items.Add("바탕화면 바로가기 찾기", null, delegate { RevealShortcut(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("종료", null, delegate { Send(proc, "exit"); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { Send(proc, "open"); };
            tray.Visible = true;
            timer.Interval = 200;
            timer.Tick += delegate {
                if (proc.HasExited) Application.ExitThread();
                else if (reopen.WaitOne(0)) Send(proc, "open");
            };
            timer.Start();
            Application.Run();
            tray.Visible = false;
            return proc.ExitCode;
        }
    }

    [STAThread]
    static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--shortcut") return Shortcut() == null ? 12 : 0;
        bool check = args.Length == 1 && args[0] == "--smoke";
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
            string python = Path.Combine(root, @".venv\Scripts\python.exe");
            try {
                var info = new ProcessStartInfo(python, "-X utf8 -m tools.desktop.launcher --tray" + (check ? " --smoke" : ""));
                info.WorkingDirectory = root;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardInput = true;
                info.EnvironmentVariables.Remove("PYTHONHOME");
                info.EnvironmentVariables.Remove("PYTHONPATH");
                using (var proc = Process.Start(info)) {
                    int result = Supervise(proc, reopen);
                    if (check || result == 0) return result;
                }
            } catch (Exception) {}
            if (!check) MessageBox.Show("프로젝트 폴더에서 setup.ps1로 Python 및 Tk 설치 상태를 확인해 주세요.", "StockScope");
            return 11;
        }
    }
}
