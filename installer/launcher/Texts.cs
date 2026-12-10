using System.Globalization;

namespace PrReviewer.Launcher;

internal static class Texts
{
    private static readonly bool Portuguese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "pt";

    public static string Starting => Portuguese ? "Iniciando o PR Reviewer…" : "Starting PR Reviewer…";

    public static string ServerFailed(string log) => Portuguese
        ? $"O servidor do PR Reviewer não respondeu.\nVeja o log em {log}"
        : $"The PR Reviewer server did not answer.\nSee the log at {log}";

    public static string WebViewMissing => Portuguese
        ? "Esta janela precisa do Microsoft Edge WebView2 Runtime, que não foi encontrado.\nInstale-o em https://developer.microsoft.com/microsoft-edge/webview2/"
        : "This window needs the Microsoft Edge WebView2 Runtime, which was not found.\nInstall it from https://developer.microsoft.com/microsoft-edge/webview2/";
}
