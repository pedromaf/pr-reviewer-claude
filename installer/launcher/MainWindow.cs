using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace PrReviewer.Launcher;

internal sealed class MainWindow : Form
{
    private const string WindowKey = @"Software\PR Reviewer\Window";
    private const int WM_NCCALCSIZE = 0x0083;
    private const int WM_NCHITTEST = 0x0084;
    private const int HTCLIENT = 1;
    private const int HTCAPTION = 2;
    private const int HTTOP = 12;
    private const int HTTOPLEFT = 13;
    private const int HTTOPRIGHT = 14;
    private const int ResizeBand = 6;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private const string ThemeWatcher = """
        (() => {
          let sent = null;
          const send = () => {
            const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
            if (theme === sent) return;
            sent = theme;
            window.chrome.webview.postMessage(theme);
          };
          const watch = () => {
            send();
            new MutationObserver(send).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
          };
          if (document.documentElement) watch();
          else document.addEventListener("DOMContentLoaded", watch, { once: true });
        })();
        """;

    private readonly Installation _install;
    private readonly TrayContext _owner;
    private readonly Label _status;
    private readonly WebView2 _web;
    private readonly TitleBar _titleBar;
    private bool _closing;
    private string _pageTheme = "dark";
    private string? _target;
    private bool _loaded;

    public MainWindow(Installation install, TrayContext owner, string? target)
    {
        _install = install;
        _owner = owner;
        _target = target;
        Text = "PR Reviewer";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Theme.Background;
        StartPosition = FormStartPosition.Manual;
        MinimumSize = new Size(800, 500);
        LoadBounds();

        _status = new Label
        {
            Dock = DockStyle.Fill,
            TextAlign = ContentAlignment.MiddleCenter,
            ForeColor = Theme.Muted,
            BackColor = Theme.Background,
            Font = new Font("Segoe UI", 12f),
            Text = Texts.Starting,
        };
        _web = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Theme.Background,
            Visible = false,
        };
        _titleBar = new TitleBar(this, Icon);
        Controls.Add(_web);
        Controls.Add(_status);
        Controls.Add(_titleBar);
    }

    public void CloseNow()
    {
        if (IsDisposed) return;
        _closing = true;
        Close();
    }

    public void BringForward()
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        TopMost = true;
        TopMost = false;
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        Theme.WindowFrame(Handle, dark: true);
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
        {
            var before = Marshal.PtrToStructure<NcCalcSizeParams>(m.LParam);
            base.WndProc(ref m);
            var after = Marshal.PtrToStructure<NcCalcSizeParams>(m.LParam);
            var frame = after.Client.Left - before.Client.Left;
            after.Client.Top = before.Client.Top + (IsZoomed(Handle) ? frame : 0);
            Marshal.StructureToPtr(after, m.LParam, false);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_NCHITTEST)
        {
            base.WndProc(ref m);
            var value = m.LParam.ToInt64();
            var screenPoint = new Point((short)(value & 0xFFFF), (short)((value >> 16) & 0xFFFF));
            var point = PointToClient(screenPoint);
            if (!ClientRectangle.Contains(point)) return;
            m.Result = _titleBar.IsOverButton(screenPoint) ? (IntPtr)HTCLIENT : (IntPtr)HitTest(point);
            return;
        }
        base.WndProc(ref m);
    }

    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        _titleBar?.SetMaximized(WindowState == FormWindowState.Maximized);
    }

    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        _titleBar.SetActive(true);
    }

    protected override void OnDeactivate(EventArgs e)
    {
        base.OnDeactivate(e);
        _titleBar.SetActive(false);
    }

    protected override void OnTextChanged(EventArgs e)
    {
        base.OnTextChanged(e);
        _titleBar?.Invalidate();
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        var running = await _owner.ServerReady();
        if (IsDisposed) return;
        if (!running)
        {
            _status.Text = Texts.ServerFailed(_install.ServerLog);
            return;
        }

        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, _install.WebViewData);
            await _web.EnsureCoreWebView2Async(environment);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            _status.Text = Texts.WebViewMissing;
            return;
        }
        if (IsDisposed) return;

        var core = _web.CoreWebView2;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.NewWindowRequested += (_, args) =>
        {
            args.Handled = true;
            OpenOutside(args.Uri);
        };
        core.NavigationStarting += (_, args) =>
        {
            if (IsOwn(args.Uri)) return;
            args.Cancel = true;
            OpenOutside(args.Uri);
        };
        core.WindowCloseRequested += (_, _) => _owner.ExitAll();
        core.WebMessageReceived += (_, args) =>
        {
            if (!IsOwn(args.Source)) return;
            try
            {
                FollowPageTheme(args.TryGetWebMessageAsString());
            }
            catch (ArgumentException)
            {
            }
        };
        await core.AddScriptToExecuteOnDocumentCreatedAsync(ThemeWatcher);
        if (IsDisposed) return;
        core.NavigationCompleted += (_, _) =>
        {
            _web.Visible = true;
            _status.Visible = false;
        };
        core.Navigate(_install.BaseUrl + (_target ?? ""));
        _target = null;
        _loaded = true;
    }

    public void Open(string target)
    {
        if (!_loaded)
        {
            _target = target;
            return;
        }
        _web.CoreWebView2.Navigate(_install.BaseUrl + target);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!_closing && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            BeginInvoke(new Action(() => _owner.RequestClose(this)));
            return;
        }
        SaveBounds();
        base.OnFormClosing(e);
    }

    private int HitTest(Point point)
    {
        if (WindowState == FormWindowState.Normal && point.Y < ResizeBand)
        {
            if (point.X < ResizeBand * 2) return HTTOPLEFT;
            if (point.X >= ClientSize.Width - ResizeBand * 2) return HTTOPRIGHT;
            return HTTOP;
        }
        return point.Y < _titleBar.Height ? HTCAPTION : HTCLIENT;
    }

    private void FollowPageTheme(string theme)
    {
        if (theme != "dark" && theme != "light") return;
        if (theme == _pageTheme) return;
        _pageTheme = theme;
        var dark = theme == "dark";
        Theme.WindowFrame(Handle, dark);
        _titleBar.SetPalette(dark ? TitleBarPalette.Dark : TitleBarPalette.Light);
    }

    private bool IsOwn(string uri) =>
        uri.StartsWith(_install.BaseUrl, StringComparison.OrdinalIgnoreCase) || uri.StartsWith("about:", StringComparison.OrdinalIgnoreCase);

    private static void OpenOutside(string uri)
    {
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var parsed)) return;
        if (parsed.Scheme != Uri.UriSchemeHttp && parsed.Scheme != Uri.UriSchemeHttps) return;
        Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true })?.Dispose();
    }

    private void LoadBounds()
    {
        var area = Screen.PrimaryScreen.WorkingArea;
        var fallback = new Rectangle(area.X + area.Width / 10, area.Y + area.Height / 10, area.Width * 8 / 10, area.Height * 8 / 10);
        using var key = Registry.CurrentUser.OpenSubKey(WindowKey);
        var saved = key is null
            ? fallback
            : new Rectangle((int)key.GetValue("X", fallback.X), (int)key.GetValue("Y", fallback.Y), (int)key.GetValue("Width", fallback.Width), (int)key.GetValue("Height", fallback.Height));
        var visible = false;
        foreach (var screen in Screen.AllScreens)
        {
            if (screen.WorkingArea.IntersectsWith(saved)) visible = true;
        }
        Bounds = visible ? saved : fallback;
        if (key is not null && (int)key.GetValue("Maximized", 0) == 1) WindowState = FormWindowState.Maximized;
    }

    private void SaveBounds()
    {
        var bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        using var key = Registry.CurrentUser.CreateSubKey(WindowKey);
        key.SetValue("X", bounds.X, RegistryValueKind.DWord);
        key.SetValue("Y", bounds.Y, RegistryValueKind.DWord);
        key.SetValue("Width", bounds.Width, RegistryValueKind.DWord);
        key.SetValue("Height", bounds.Height, RegistryValueKind.DWord);
        key.SetValue("Maximized", WindowState == FormWindowState.Maximized ? 1 : 0, RegistryValueKind.DWord);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NcCalcSizeParams
    {
        public Rect Client;
        public Rect Before;
        public Rect BeforeClient;
        public IntPtr Position;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsZoomed(IntPtr window);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
