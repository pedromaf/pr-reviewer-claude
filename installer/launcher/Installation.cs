using System;
using System.Collections.Generic;
using System.IO;
using System.Web.Script.Serialization;

namespace PrReviewer.Launcher;

internal sealed class Installation
{
    private const int DefaultPort = 4319;

    public Installation(string root)
    {
        Root = root;
        AppDirectory = Path.Combine(root, "app");
        NodeDirectory = Path.Combine(root, "runtime", "node");
        GitDirectory = Path.Combine(root, "runtime", "git", "cmd");
        var config = ReadConfig(Path.Combine(AppDirectory, "config.json"));
        DataDirectory = ReadDataDirectory(config, AppDirectory);
        Port = ReadPort(config);
    }

    public string Root { get; }
    public string AppDirectory { get; }
    public string NodeDirectory { get; }
    public string GitDirectory { get; }
    public string DataDirectory { get; }
    public int Port { get; }

    public string Node => Path.Combine(NodeDirectory, "node.exe");
    public string BaseUrl => $"http://127.0.0.1:{Port}/";
    public string ServerLog => Path.Combine(DataDirectory, "desktop-server.log");
    public string ServerErrorLog => Path.Combine(DataDirectory, "desktop-server.err.log");
    public string WebViewData => Path.Combine(DataDirectory, "webview");

    private static Dictionary<string, object> ReadConfig(string configPath)
    {
        if (!File.Exists(configPath)) return new Dictionary<string, object>();
        try
        {
            return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(configPath)) ?? new Dictionary<string, object>();
        }
        catch (Exception exception) when (exception is IOException or ArgumentException or InvalidOperationException)
        {
            return new Dictionary<string, object>();
        }
    }

    private static string ReadDataDirectory(Dictionary<string, object> config, string appDirectory)
    {
        if (config.TryGetValue("dataDir", out var value) && value is string dataDir && dataDir.Trim() != "")
        {
            return Path.GetFullPath(Path.Combine(appDirectory, dataDir));
        }
        var localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (string.IsNullOrEmpty(localData)) localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localData, "pr-reviewer");
    }

    private static int ReadPort(Dictionary<string, object> config) =>
        config.TryGetValue("port", out var value) && value is int port && port > 0 && port < 65536 ? port : DefaultPort;
}
