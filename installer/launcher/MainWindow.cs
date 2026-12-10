using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace PrReviewer.Launcher;

internal sealed class MainWindow : Form
{
    private const string WindowKey = @"Software\PR Reviewer\Window";

    private readonly Installation _install;
    private readonly TrayContext _owner;
    private readonly Label _status;
    private readonly WebView2 _web;
    private bool _closing;

    public MainWindow(Installation install, TrayContext owner)
    {
        _install = install;
        _owner = owner;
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
        Controls.Add(_web);
        Controls.Add(_status);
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
        Theme.DarkTitleBar(Handle);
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
        core.NavigationCompleted += (_, _) =>
        {
            _web.Visible = true;
            _status.Visible = false;
        };
        core.Navigate(_install.BaseUrl);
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
}
