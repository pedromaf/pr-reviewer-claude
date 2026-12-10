using Microsoft.Win32;

namespace PrReviewer.Launcher;

internal enum CloseAction
{
    Ask,
    Background,
    Quit,
}

internal static class Preferences
{
    private const string Key = @"Software\PR Reviewer";

    public static CloseAction CloseAction
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(Key);
            return (key?.GetValue("CloseAction") as string) switch
            {
                "background" => CloseAction.Background,
                "quit" => CloseAction.Quit,
                _ => CloseAction.Ask,
            };
        }
        set
        {
            using var key = Registry.CurrentUser.CreateSubKey(Key);
            key.SetValue("CloseAction", value switch
            {
                CloseAction.Background => "background",
                CloseAction.Quit => "quit",
                _ => "ask",
            });
        }
    }

    public static bool TrayHintShown
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(Key);
            return key?.GetValue("TrayHintShown") is int shown && shown == 1;
        }
        set
        {
            using var key = Registry.CurrentUser.CreateSubKey(Key);
            key.SetValue("TrayHintShown", value ? 1 : 0, RegistryValueKind.DWord);
        }
    }
}
