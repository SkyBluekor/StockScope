using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

sealed class StockWindow : Form {
    const string Origin = "http://127.0.0.1:5173";
    readonly string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StockScope");
    readonly WebView2 browser = new WebView2();
    readonly Action<string> send;
    readonly bool smoke;
    readonly NotifyIcon trayIcon;
    bool started, closing, pulseAck;
    DateTime lastPulse=DateTime.MinValue, lastEntryAlert=DateTime.MinValue;
    public int Result;
    string FileAt(string name) { return Path.Combine(folder, name); }

    public StockWindow(Action<string> command, NotifyIcon icon, bool check) {
        send = command;
        smoke = check;
        trayIcon = icon;
        Result = check ? 43 : 0;
        Text = "StockScope";
        Icon = icon.Icon;
        MinimumSize = new Size(780, 540);
        Size = new Size(1350, 900);
        StartPosition = FormStartPosition.CenterScreen;
        Directory.CreateDirectory(folder);
        try {
            var rect = (Rectangle)new RectangleConverter().ConvertFromInvariantString(File.ReadAllText(FileAt("bounds")));
            if (Screen.FromRectangle(rect).WorkingArea.Contains(rect) && rect.Width >= 780 && rect.Height >= 540) {
                StartPosition = FormStartPosition.Manual;
                Bounds = rect;
            }
        } catch (Exception) {}
        browser.Dock = DockStyle.Fill;
        Controls.Add(browser);
        FormClosing += ClosingWindow;
    }

    public void Reveal() {
        if (!started) { send("open"); return; }
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    public void PulseEntryMonitor() {
        if (smoke || closing || !started || (Visible && WindowState != FormWindowState.Minimized)) return;
        if ((DateTime.UtcNow-lastPulse).TotalSeconds < 5) return;
        lastPulse=DateTime.UtcNow;
        try { if (browser.CoreWebView2 != null && browser.Source != null &&
            browser.Source.AbsoluteUri.StartsWith(Origin + "/", StringComparison.Ordinal))
            browser.CoreWebView2.PostWebMessageAsString("entry-monitor-tick"); }
        catch (Exception) {}
    }

    public async void Ready() {
        if (started) { browser.Reload(); Reveal(); return; }
        started = true;
        Reveal();
        try {
            var env = await CoreWebView2Environment.CreateAsync(null, FileAt(smoke ? "TestProfile" : "Profile"));
            await browser.EnsureCoreWebView2Async(env);
            var view = browser.CoreWebView2;
            view.Settings.AreDefaultContextMenusEnabled = false;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.IsStatusBarEnabled = false;
            ulong navigation = 0;
            view.NavigationStarting += (s,e) => {
                if (!e.Uri.StartsWith(Origin + "/", StringComparison.Ordinal)) e.Cancel = true;
                else navigation = e.NavigationId;
            };
            view.NewWindowRequested += (s,e) => { e.Handled = true; };
            view.WebMessageReceived += (s,e) => {
                if (!e.Source.StartsWith(Origin + "/", StringComparison.Ordinal)) return;
                string msg;
                try { msg = e.TryGetWebMessageAsString(); } catch (Exception) { return; }
                if (msg == "entry-monitor-pulse-ack") pulseAck=true;
                if (msg == "settings") send("settings");
                if (!smoke && !closing && msg == "entry-monitor-alert" &&
                    (DateTime.UtcNow-lastEntryAlert).TotalSeconds >= 5) {
                    lastEntryAlert=DateTime.UtcNow;
                    trayIcon.ShowBalloonTip(4000, "StockScope", "진입 계획 조건 확인 · 종목 찾기에서 최신 판단을 확인하세요.", ToolTipIcon.Info);
                }
            };
            view.NavigationCompleted += async (s,e) => {
                if (e.NavigationId != navigation) return;
                int result = 43;
                try {
                    if (e.IsSuccess) for (int i=0; i<40; i++) {
                        if (await view.ExecuteScriptAsync("!!document.querySelector('#root .brand') && document.documentElement.dataset.stockscopeVersion === '" + Application.ProductVersion + "'") == "true") {
                            result = 0;
                            break;
                        }
                        await System.Threading.Tasks.Task.Delay(200);
                        if (e.NavigationId != navigation || closing) return;
                    }
                } catch (Exception) { result = 44; }
                if (e.NavigationId != navigation || closing) return;
                if (smoke && result == 0) {
                    // Test the actual hidden WebView bridge, not an investment signal.
                    Hide();
                    for (int i=0; i<40 && !pulseAck; i++) {
                        if (i % 5 == 0) view.PostWebMessageAsString("entry-monitor-tick");
                        await System.Threading.Tasks.Task.Delay(200);
                    }
                    if (!pulseAck) result=45;
                }
                Result = result;
                if (smoke) Quit();
                else if (Result != 0 || !e.IsSuccess) {
                    MessageBox.Show("화면 버전을 확인하지 못했습니다. StockScope 설치 파일로 복구한 뒤 다시 실행하세요.", Text);
                    Quit();
                }
            };
            view.Navigate(Origin + "/?build=" + Uri.EscapeDataString(Application.ProductVersion));
        } catch (Exception) {
            Result = 42;
            if (!smoke) MessageBox.Show("Microsoft Edge WebView2 Runtime 설치와 앱 폴더 권한을 확인하세요.", Text);
            Quit();
        }
    }

    void RememberBounds() {
        var rect = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try { File.WriteAllText(FileAt("bounds"), new RectangleConverter().ConvertToInvariantString(rect)); }
        catch (IOException) {}
    }

    public void Quit() {
        if (closing) return;
        closing = true;
        if (!smoke && started) RememberBounds();
        Hide();
        send("exit");
    }

    public void ResetChoice() {
        if (File.Exists(FileAt("close"))) File.Delete(FileAt("close"));
    }

    void ClosingWindow(object sender, FormClosingEventArgs e) {
        if (closing || e.CloseReason != CloseReason.UserClosing) return;
        e.Cancel = true;
        RememberBounds();
        string choice = File.Exists(FileAt("close")) ? File.ReadAllText(FileAt("close")) : "";
        if (choice != "quit" && choice != "watch") {
            using (Form dialog = new Form()) {
                dialog.Text = "StockScope를 종료할까요?";
                dialog.ClientSize = new Size(386, 96);
                dialog.StartPosition = FormStartPosition.CenterParent;
                dialog.FormBorderStyle = FormBorderStyle.FixedDialog;
                dialog.MinimizeBox = dialog.MaximizeBox = false;
                var remember = new CheckBox { Text="다음부터 이 선택 기억하기", AutoSize=true, Left=15, Top=62 };
                dialog.Controls.Add(remember);
                dialog.Controls.Add(new Button { Text="완전히 종료", Left=12, Top=12, Width=120, Height=36, DialogResult=DialogResult.Yes });
                dialog.Controls.Add(new Button { Text="백그라운드에서 감시 유지", Left=143, Top=12, Width=230, Height=36, DialogResult=DialogResult.No });
                DialogResult selected = dialog.ShowDialog(this);
                if (selected == DialogResult.Cancel) return;
                choice = selected == DialogResult.Yes ? "quit" : "watch";
                if (remember.Checked) File.WriteAllText(FileAt("close"), choice);
            }
        }
        if (choice == "quit") Quit(); else Hide();
    }
}
