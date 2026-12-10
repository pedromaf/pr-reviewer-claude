using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace PrReviewer.Launcher;

internal static class Program
{
    public const string AppUserModelId = "PRReviewer.Desktop";

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    [STAThread]
    private static int Main(string[] args)
    {
        var install = new Installation(AppDomain.CurrentDomain.BaseDirectory);
        var mode = args.Length > 0 ? args[0] : "";

        if (mode == "--background") return Server.Ensure(install) ? 0 : 1;
        if (mode == "--stop") return Server.Stop(install) ? 0 : 1;

        SetCurrentProcessExplicitAppUserModelID(AppUserModelId);
        using var activation = new EventWaitHandle(false, EventResetMode.AutoReset, AppUserModelId + ".Activate", out var first);
        if (!first)
        {
            activation.Set();
            return 0;
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainWindow(install, activation));
        return 0;
    }
}
