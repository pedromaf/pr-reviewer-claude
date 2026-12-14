using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace PrReviewer.Launcher;

internal static class Server
{
    private static readonly HttpClient Http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(2) };

    public static bool Healthy(Installation install) => Health(install) is not null;

    private static string? Health(Installation install)
    {
        try
        {
            using var response = Http.GetAsync(install.BaseUrl + "api/health").GetAwaiter().GetResult();
            return response.IsSuccessStatusCode ? response.Content.ReadAsStringAsync().GetAwaiter().GetResult() : null;
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException)
        {
            return null;
        }
    }

    private static bool RunsOwnRuntime(Installation install, string health)
    {
        try
        {
            var fields = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(health);
            return fields.TryGetValue("runtime", out var runtime)
                && runtime is string path
                && string.Equals(Path.GetFullPath(path), Path.GetFullPath(install.Node), StringComparison.OrdinalIgnoreCase);
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    public static bool Ensure(Installation install)
    {
        if (Healthy(install)) return true;
        if (!File.Exists(install.Node)) return false;
        using var process = Start(install);
        return WaitFor(install, healthy: true, TimeSpan.FromSeconds(60), process);
    }

    public static bool StopOwn(Installation install)
    {
        var health = Health(install);
        if (health is null || !RunsOwnRuntime(install, health)) return true;
        return Quit(install);
    }

    public static bool Quit(Installation install)
    {
        if (!Healthy(install)) return true;
        try
        {
            using var response = Http.PostAsync(install.BaseUrl + "api/quit", new StringContent("")).GetAwaiter().GetResult();
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException)
        {
        }
        return WaitFor(install, healthy: false, TimeSpan.FromSeconds(15), null);
    }

    public static bool AgentsBusy(Installation install) =>
        QueueBusy(install, "api/agent/queue") || QueueBusy(install, "api/author/queue");

    private static bool QueueBusy(Installation install, string path)
    {
        try
        {
            using var response = Http.GetAsync(install.BaseUrl + path).GetAwaiter().GetResult();
            if (!response.IsSuccessStatusCode) return false;
            var body = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            var queue = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(body);
            var running = queue.TryGetValue("running", out var current) && current is not null;
            var waiting = queue.TryGetValue("queued", out var queued) && queued is System.Collections.ICollection items && items.Count > 0;
            return running || waiting;
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException or ArgumentException or InvalidOperationException)
        {
            return false;
        }
    }

    private static Process Start(Installation install)
    {
        Directory.CreateDirectory(install.DataDirectory);
        var command = $"\"\"{install.Node}\" src\\server\\main.ts >> \"{install.ServerLog}\" 2>> \"{install.ServerErrorLog}\"\"";
        var info = new ProcessStartInfo(Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe", "/d /s /c " + command)
        {
            WorkingDirectory = install.AppDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        info.EnvironmentVariables["PATH"] = string.Join(";", install.NodeDirectory, install.GitDirectory, path);
        info.EnvironmentVariables["PR_REVIEWER_LINK_BASE"] = Links.Base;
        info.EnvironmentVariables["PR_REVIEWER_TOAST_APP_ID"] = Program.AppUserModelId;
        return Process.Start(info);
    }

    private static bool WaitFor(Installation install, bool healthy, TimeSpan limit, Process? process)
    {
        var deadline = DateTime.UtcNow + limit;
        while (DateTime.UtcNow < deadline)
        {
            if (Healthy(install) == healthy) return true;
            if (process is not null && process.HasExited) return false;
            Thread.Sleep(500);
        }
        return false;
    }
}
