using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class Launcher {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr FindWindow(string cls, string name);
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hwnd);

    [STAThread]
    static int Main(string[] args) {
        bool check = args.Length == 1 && args[0] == "--smoke";
        bool first;
        using (var mutex = new Mutex(true, @"Local\StockScopeLauncher_v1", out first)) {
            if (!first) {
                var window = FindWindow(null, "StockScope Launcher");
                if (window != IntPtr.Zero) {
                    ShowWindow(window, 9);
                    SetForegroundWindow(window);
                }
                return check ? 10 : 0;
            }
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string python = Path.Combine(root, @".venv\Scripts\python.exe");
            try {
                var info = new ProcessStartInfo(python, "-X utf8 -m tools.desktop.launcher" + (check ? " --smoke" : ""));
                info.WorkingDirectory = root;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.EnvironmentVariables.Remove("PYTHONHOME");
                info.EnvironmentVariables.Remove("PYTHONPATH");
                using (var proc = Process.Start(info)) {
                    proc.WaitForExit();
                    if (check || proc.ExitCode == 0) return proc.ExitCode;
                }
            } catch (Exception) {}
            if (!check) MessageBox.Show("프로젝트 폴더에서 setup.ps1로 Python 및 Tk 설치 상태를 확인해 주세요.", "StockScope");
            return 11;
        }
    }
}
