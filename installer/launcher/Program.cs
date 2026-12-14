using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace PrReviewer.Launcher;

internal static class Program
{
    public const string AppUserModelId = "PRReviewer.Desktop";
    private static readonly string Scope = AppUserModelId + "." + FolderHash(AppDomain.CurrentDomain.BaseDirectory);
    private static readonly string InstanceName = Scope + ".Instance";
    private static readonly string ActivateName = Scope + ".Activate";
    private static readonly string ExitName = Scope + ".Exit";

    private static string FolderHash(string folder)
    {
        using var sha = System.Security.Cryptography.SHA256.Create();
        var bytes = sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(System.IO.Path.GetFullPath(folder).TrimEnd('\\').ToUpperInvariant()));
        return BitConverter.ToString(bytes, 0, 6).Replace("-", "");
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    [STAThread]
    private static int Main(string[] args)
    {
        var install = new Installation(AppDomain.CurrentDomain.BaseDirectory);
        var mode = args.Length > 0 ? args[0] : "";
        var target = Links.Target(args);

        if (mode == "--stop")
        {
            CloseRunningInstance();
            return Server.StopOwn(install) ? 0 : 1;
        }

        SetCurrentProcessExplicitAppUserModelID(AppUserModelId);
        using var instance = new Mutex(true, InstanceName, out var first);
        using var activation = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateName);
        if (!first)
        {
            if (target is not null) Links.Hand(install, target);
            if (mode != "--background") activation.Set();
            return 0;
        }

        using var exit = new EventWaitHandle(false, EventResetMode.AutoReset, ExitName);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new TrayContext(install, activation, exit, showWindow: mode != "--background", target));
        instance.ReleaseMutex();
        return 0;
    }

    private static void CloseRunningInstance()
    {
        if (!EventWaitHandle.TryOpenExisting(ExitName, out var exit)) return;
        using (exit) exit.Set();
        if (!Mutex.TryOpenExisting(InstanceName, out var instance)) return;
        using (instance)
        {
            try
            {
                if (instance.WaitOne(TimeSpan.FromSeconds(10))) instance.ReleaseMutex();
            }
            catch (AbandonedMutexException)
            {
            }
        }
    }
}
