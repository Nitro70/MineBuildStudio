using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MineBuildStudio;

static class Program
{
    /// <summary>
    /// MineBuildStudio.exe                the app window
    /// MineBuildStudio.exe --headless     no window, just the page server (for testing in a browser); --ui-port N
    /// MineBuildStudio.exe --selftest     opens the real window off-screen, checks the page loaded, writes selftest.txt
    /// MineBuildStudio.exe --screenshot F  the same, then saves a 1600x940 picture of the window to F (for the README)
    /// --data DIR    keep settings, autosave, library and caches in DIR instead of AppData and Documents
    /// --www DIR     serve the page from DIR (development)
    /// --mcp URL     use this MCP address for this run only
    /// --old DIR     test the move from AIBuild Studio: DIR\AIBuildStudio and DIR\AIBuild Studio stand in for the old folders
    /// </summary>
    [STAThread]
    static int Main(string[] args)
    {
        bool headless = args.Contains("--headless");
        string? shot = ArgValue(args, "--screenshot") is { } sp ? Path.GetFullPath(sp) : null;
        bool selfTest = args.Contains("--selftest") || shot != null;
        if (ArgValue(args, "--data") is { } data) AppPaths.UseDataRoot(data);
        if (ArgValue(args, "--www") is { } www) UiServer.DiskRoot = Path.GetFullPath(www);
        int port = ArgInt(args, "--ui-port") ?? FreePort();

        // one copy per data folder: two would fight over the autosave and the block bundle
        string lockName = @"Local\MineBuildStudio-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(AppPaths.DataRoot.ToLowerInvariant())))[..16];
        using var single = new Mutex(true, lockName, out bool firstCopy);
        if (!firstCopy)
        {
            if (headless || selfTest) { Console.WriteLine("Another MineBuild Studio is already using " + AppPaths.DataRoot); return 2; }
            ShowOtherCopy();
            return 0;
        }

        if (ArgValue(args, "--old") is { } old) AppPaths.CopyFromOldName(Path.GetFullPath(old));
        else if (ArgValue(args, "--data") == null) AppPaths.CopyFromOldName();
        var settings = AppSettings.Load();
        settings.Transient = headless || selfTest || args.Contains("--mcp");
        if (ArgValue(args, "--mcp") is { } mcp) settings.McpUrl = mcp;
        var state = new AppState(settings);
        _ = state.Assets.Load(settings.JarPath);

        var server = UiServer.Start(state, port).GetAwaiter().GetResult();
        string url = $"http://127.0.0.1:{port}/";

        if (headless)
        {
            Console.WriteLine($"MineBuild Studio {AppState.Version} on {url}  data: {AppPaths.DataRoot}");
            var done = new ManualResetEventSlim();
            Console.CancelKeyPress += (_, e) => { e.Cancel = true; done.Set(); };
            done.Wait();
            server.StopAsync().GetAwaiter().GetResult();
            return 0;
        }

        ApplicationConfiguration.Initialize();
        var form = new MainForm(state, url, selfTest, shot);
        Application.Run(form);
        server.StopAsync().GetAwaiter().GetResult();
        if (form.SelfTestResult != null)
        {
            File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "selftest.txt"), form.SelfTestResult);
            return form.SelfTestResult.StartsWith("PASS") ? 0 : 1;
        }
        return 0;
    }

    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);

    /// <summary>Bring the copy that is already open to the front instead of opening a second one.</summary>
    static void ShowOtherCopy()
    {
        using var me = System.Diagnostics.Process.GetCurrentProcess();
        foreach (var p in System.Diagnostics.Process.GetProcessesByName(me.ProcessName))
        {
            using (p)
            {
                if (p.Id == me.Id || p.MainWindowHandle == IntPtr.Zero) continue;
                if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9); // restore
                SetForegroundWindow(p.MainWindowHandle);
                return;
            }
        }
        MessageBox.Show("MineBuild Studio is already open.", "MineBuild Studio", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    static string? ArgValue(string[] a, string name) { int i = Array.IndexOf(a, name); return i >= 0 && i + 1 < a.Length ? a[i + 1] : null; }
    static int? ArgInt(string[] a, string name) => int.TryParse(ArgValue(a, name), out var v) ? v : null;

    static int FreePort()
    {
        var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        int p = ((IPEndPoint)l.LocalEndpoint).Port;
        l.Stop();
        return p;
    }
}

sealed class MainForm : Form
{
    readonly AppState _state;
    readonly bool _selfTest;
    readonly WebView2 _web;
    readonly string? _screenshot;
    bool _closeAllowed;
    public string? SelfTestResult { get; private set; }
    protected override bool ShowWithoutActivation => _selfTest; // the self-test never takes focus

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    public MainForm(AppState state, string url, bool selfTest, string? screenshot = null)
    {
        _state = state;
        _selfTest = selfTest;
        _screenshot = screenshot;
        Text = "MineBuild Studio";
        MinimumSize = new Size(960, 600);
        Width = 1600;
        Height = 960;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.Black;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }

        if (selfTest)
        {
            // the real window and WebView2, but off-screen and out of the taskbar (no popup)
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32000, -32000);
            ShowInTaskbar = false;
            Opacity = 0;
            if (screenshot != null) ClientSize = new Size(1600, 940);
        }
        else if (state.Settings.WindowBounds is [var x, var y, var w, var h] && w >= 960 && h >= 600 &&
                 Screen.AllScreens.Any(sc => sc.WorkingArea.IntersectsWith(new Rectangle(x, y, w, h))))
        {
            StartPosition = FormStartPosition.Manual;
            Bounds = new Rectangle(x, y, w, h);
            if (state.Settings.WindowMaximized) WindowState = FormWindowState.Maximized;
        }

        // exports ask where to save with the normal Save As dialog (never in the self-test)
        if (!selfTest) UiServer.AskSavePath = (folder, file, filter) =>
        {
            var done = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
            BeginInvoke(() =>
            {
                try
                {
                    using var d = new SaveFileDialog
                    {
                        Title = "Export schematic", InitialDirectory = folder, FileName = file, Filter = filter,
                        DefaultExt = Path.GetExtension(file).TrimStart('.'), AddExtension = true, OverwritePrompt = true,
                    };
                    done.SetResult(d.ShowDialog(this) == DialogResult.OK ? d.FileName : null);
                }
                catch (Exception ex) { done.SetException(ex); }
            });
            return done.Task;
        };

        _web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Black };
        Controls.Add(_web);
        Load += async (_, _) =>
        {
            try
            {
                var env = await CoreWebView2Environment.CreateAsync(null, AppPaths.WebViewDir);
                await _web.EnsureCoreWebView2Async(env);
                var core = _web.CoreWebView2;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false; // Ctrl+F, Ctrl+P etc. belong to the editor
                core.Settings.IsZoomControlEnabled = false;
                core.NewWindowRequested += (_, e) => e.Handled = true;
                if (selfTest) core.NavigationCompleted += async (_, e) => await RunSelfTest(e.IsSuccess, e.WebErrorStatus.ToString());
                core.Navigate(url);
            }
            catch (Exception ex)
            {
                if (selfTest) { SelfTestResult = "FAIL " + ex.Message; Close(); return; }
                MessageBox.Show(this, "MineBuild Studio needs the Microsoft Edge WebView2 Runtime.\n\n" + ex.Message, "MineBuild Studio",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        };
        FormClosing += OnClosing;
    }

    async Task RunSelfTest(bool navigated, string status)
    {
        string result = "FAIL navigation " + status;
        if (navigated)
        {
            result = "FAIL the editor did not report ready within 60 s";
            for (int i = 0; i < 240; i++)
            {
                await Task.Delay(250);
                var js = await _web.CoreWebView2.ExecuteScriptAsync("window.__mbs && window.__mbs.selfTest ? JSON.stringify(window.__mbs.selfTest()) : 'null'");
                var text = System.Text.Json.JsonSerializer.Deserialize<string>(js) ?? "null";
                if (text == "null" || text.Contains("\"ready\":false")) continue;
                result = (text.Contains("\"ok\":true") ? "PASS " : "FAIL ") + text;
                if (_screenshot != null && result.StartsWith("PASS"))
                {
                    // let the block pictures and meshes finish, then take the picture
                    await _web.CoreWebView2.ExecuteScriptAsync("window.__mbs.app.editor.frameAll()");
                    await Task.Delay(4000);
                    Directory.CreateDirectory(Path.GetDirectoryName(_screenshot)!);
                    await using var fs = File.Create(_screenshot);
                    await _web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                }
                break;
            }
        }
        SelfTestResult = result;
        _closeAllowed = true;
        Close();
    }

    async void OnClosing(object? sender, FormClosingEventArgs e)
    {
        if (!_selfTest && !_state.Settings.Transient)
        {
            var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            _state.Settings.WindowBounds = [b.X, b.Y, b.Width, b.Height];
            _state.Settings.WindowMaximized = WindowState == FormWindowState.Maximized;
            try { _state.Settings.Save(); } catch (IOException) { }
        }
        if (_closeAllowed || _web.CoreWebView2 == null) return;
        // never hold up Windows shutting down or Task Manager
        if (e.CloseReason is CloseReason.WindowsShutDown or CloseReason.TaskManagerClosing) return;

        // the page autosaves a moment after each change; let it write the last one before we go
        e.Cancel = true;
        _closeAllowed = true;
        var flushed = new TaskCompletionSource();
        void OnMessage(object? s, CoreWebView2WebMessageReceivedEventArgs a)
        {
            try { if (a.TryGetWebMessageAsString() == "flushed") flushed.TrySetResult(); } catch (ArgumentException) { }
        }
        _web.CoreWebView2.WebMessageReceived += OnMessage;
        try
        {
            var started = await _web.CoreWebView2.ExecuteScriptAsync(
                "(window.__mbs && window.__mbs.app && window.__mbs.app.ready) ? (window.__mbs.flushAndNotify(), true) : false");
            if (started == "true") await Task.WhenAny(flushed.Task, Task.Delay(5000));
        }
        catch (Exception) { }
        Close();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        // black title bar (Windows 11), dark mode on Windows 10
        int on = 1, black = 0x000000, white = 0xF0F0F0, border = 0x1E1E1E;
        DwmSetWindowAttribute(Handle, 20, ref on, sizeof(int));
        DwmSetWindowAttribute(Handle, 35, ref black, sizeof(int));
        DwmSetWindowAttribute(Handle, 36, ref white, sizeof(int));
        DwmSetWindowAttribute(Handle, 34, ref border, sizeof(int));
    }
}
