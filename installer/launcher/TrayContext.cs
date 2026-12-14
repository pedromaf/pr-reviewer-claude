using System;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PrReviewer.Launcher;

internal sealed class TrayContext : ApplicationContext
{
    private readonly Installation _install;
    private readonly NotifyIcon _tray;
    private readonly ToolStripMenuItem _askAgain;
    private readonly Control _dispatcher;
    private readonly RegisteredWaitHandle _activationWait;
    private readonly RegisteredWaitHandle _exitWait;
    private MainWindow? _window;
    private Task<bool>? _ready;
    private bool _exiting;

    public TrayContext(Installation install, EventWaitHandle activation, EventWaitHandle exit, bool showWindow, string? target)
    {
        _install = install;
        _dispatcher = new Control();
        _dispatcher.CreateControl();

        var open = new ToolStripMenuItem(Texts.TrayOpen, null, (_, _) => ShowWindow());
        open.Font = new Font(open.Font, FontStyle.Bold);
        _askAgain = new ToolStripMenuItem(Texts.TrayAskAgain, null, (_, _) => Preferences.CloseAction = CloseAction.Ask);
        var quit = new ToolStripMenuItem(Texts.Quit, null, (_, _) => RequestQuit(_window));
        var menu = new ContextMenuStrip
        {
            Renderer = new ToolStripProfessionalRenderer(new Theme.MenuColors()),
            BackColor = Theme.Surface,
            ShowImageMargin = false,
        };
        menu.Items.AddRange(new ToolStripItem[] { open, new ToolStripSeparator(), _askAgain, quit });
        foreach (ToolStripItem item in menu.Items) item.ForeColor = Theme.Text;
        menu.Opening += (_, _) => _askAgain.Visible = Preferences.CloseAction != CloseAction.Ask;

        _tray = new NotifyIcon
        {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
            Text = Texts.TrayStarting,
            ContextMenuStrip = menu,
            Visible = true,
        };
        _tray.MouseClick += (_, e) =>
        {
            if (e.Button == MouseButtons.Left) ShowWindow();
        };
        _tray.BalloonTipClicked += (_, _) => ShowWindow();

        _activationWait = ThreadPool.RegisterWaitForSingleObject(activation, (_, _) => OnUi(() => ShowWindow(Links.Take(_install))), null, Timeout.Infinite, false);
        _exitWait = ThreadPool.RegisterWaitForSingleObject(exit, (_, _) => OnUi(ExitAll), null, Timeout.Infinite, true);

        if (showWindow) ShowWindow(target);
        else ServerReady();
    }

    public Task<bool> ServerReady()
    {
        if (_ready is { IsCompleted: false }) return _ready;
        _ready = Task.Run(() => Server.Ensure(_install));
        _ready.ContinueWith(task => OnUi(() => _tray.Text = task.Result ? Texts.TrayRunning : Texts.TrayFailed));
        return _ready;
    }

    public void RequestClose(MainWindow window)
    {
        var action = Preferences.CloseAction;
        if (action == CloseAction.Ask)
        {
            var (result, remember) = ChoiceDialog.AskClose(window, Server.AgentsBusy(_install));
            if (result == DialogResult.Cancel) return;
            action = result == DialogResult.Yes ? CloseAction.Background : CloseAction.Quit;
            if (remember) Preferences.CloseAction = action;
            if (action == CloseAction.Quit)
            {
                QuitAll();
                return;
            }
        }

        if (action == CloseAction.Quit)
        {
            if (Server.AgentsBusy(_install) && !ChoiceDialog.ConfirmQuit(window, agentsBusy: true)) return;
            QuitAll();
            return;
        }

        window.CloseNow();
        if (!Preferences.TrayHintShown)
        {
            _tray.ShowBalloonTip(5000, "PR Reviewer", Texts.StillRunning, ToolTipIcon.None);
            Preferences.TrayHintShown = true;
        }
    }

    public void ExitAll()
    {
        if (_exiting && _tray.Visible == false) return;
        _exiting = true;
        _window?.CloseNow();
        _tray.Visible = false;
        _tray.Dispose();
        _activationWait.Unregister(null);
        _exitWait.Unregister(null);
        _dispatcher.Dispose();
        ExitThread();
    }

    private void RequestQuit(IWin32Window? owner)
    {
        if (!ChoiceDialog.ConfirmQuit(owner, Server.AgentsBusy(_install))) return;
        QuitAll();
    }

    private void QuitAll()
    {
        _exiting = true;
        _window?.CloseNow();
        Task.Run(() => Server.Quit(_install)).ContinueWith(_ => OnUi(ExitAll));
    }

    private void ShowWindow() => ShowWindow(null);

    private void ShowWindow(string? target)
    {
        if (_exiting) return;
        if (_window is null || _window.IsDisposed)
        {
            var window = new MainWindow(_install, this, target);
            window.FormClosed += (_, _) =>
            {
                if (ReferenceEquals(_window, window)) _window = null;
            };
            _window = window;
            window.Show();
            return;
        }
        _window.BringForward();
        if (target is not null) _window.Open(target);
    }

    private void OnUi(Action action)
    {
        if (!_dispatcher.IsDisposed && _dispatcher.IsHandleCreated) _dispatcher.BeginInvoke(action);
    }
}
