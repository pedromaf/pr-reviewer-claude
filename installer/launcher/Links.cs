using System;
using System.IO;
using System.Text.RegularExpressions;

namespace PrReviewer.Launcher;

internal static class Links
{
    public const string Scheme = "pr-reviewer";
    public const string Base = Scheme + "://open";
    private static readonly Regex AllowedQuery = new(@"^\?(pr=\d{1,9}:\d{1,9}|view=[a-z_]{1,32})$", RegexOptions.CultureInvariant);

    public static string? Target(string[] args)
    {
        foreach (var arg in args)
        {
            if (!Uri.TryCreate(arg, UriKind.Absolute, out var uri)) continue;
            if (!string.Equals(uri.Scheme, Scheme, StringComparison.OrdinalIgnoreCase)) continue;
            return AllowedQuery.IsMatch(uri.Query) ? uri.Query : null;
        }
        return null;
    }

    public static void Hand(Installation install, string target)
    {
        try
        {
            Directory.CreateDirectory(install.DataDirectory);
            File.WriteAllText(PendingPath(install), target);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }
    }

    public static string? Take(Installation install)
    {
        var path = PendingPath(install);
        try
        {
            if (!File.Exists(path)) return null;
            var target = File.ReadAllText(path).Trim();
            File.Delete(path);
            return AllowedQuery.IsMatch(target) ? target : null;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static string PendingPath(Installation install) => Path.Combine(install.DataDirectory, "desktop-open.txt");
}
