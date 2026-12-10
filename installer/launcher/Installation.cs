using System;
using System.IO;
using System.Text.RegularExpressions;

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
        DataDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "pr-reviewer");
        Port = ReadPort(Path.Combine(AppDirectory, "config.json"));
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

    private static int ReadPort(string configPath)
    {
        if (!File.Exists(configPath)) return DefaultPort;
        try
        {
            var match = Regex.Match(File.ReadAllText(configPath), "\"port\"\\s*:\\s*(\\d+)");
            if (match.Success && int.TryParse(match.Groups[1].Value, out var port) && port > 0 && port < 65536) return port;
        }
        catch (IOException)
        {
        }
        return DefaultPort;
    }
}
