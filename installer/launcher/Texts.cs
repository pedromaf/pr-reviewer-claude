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

    public static string CloseTitle => Portuguese ? "Fechar o PR Reviewer" : "Close PR Reviewer";

    public static string CloseQuestion => Portuguese
        ? "Deixar o PR Reviewer rodando em segundo plano, ou encerrar?\nEm segundo plano a fila continua atualizando, os agentes seguem trabalhando e os avisos chegam. A janela volta pelo ícone na bandeja."
        : "Keep PR Reviewer running in the background, or quit?\nIn the background the queue keeps refreshing, the agents keep working and notifications arrive. The window comes back from the tray icon.";

    public static string QuitTitle => Portuguese ? "Encerrar o PR Reviewer" : "Quit PR Reviewer";

    public static string QuitQuestion => Portuguese
        ? "Encerrar o PR Reviewer? A fila para de atualizar e os avisos deixam de chegar até você abrir de novo."
        : "Quit PR Reviewer? The queue stops refreshing and notifications stop until you open it again.";

    public static string AgentsBusy => Portuguese
        ? "Um agente está trabalhando ou tem PRs na fila. Encerrar interrompe esse trabalho."
        : "An agent is working or has pull requests queued. Quitting interrupts that work.";

    public static string KeepRunning => Portuguese ? "Deixar em segundo plano" : "Keep running";
    public static string Quit => Portuguese ? "Encerrar" : "Quit";
    public static string Cancel => Portuguese ? "Cancelar" : "Cancel";
    public static string Remember => Portuguese ? "Lembrar minha escolha" : "Remember my choice";

    public static string TrayOpen => Portuguese ? "Abrir o PR Reviewer" : "Open PR Reviewer";
    public static string TrayAskAgain => Portuguese ? "Perguntar de novo ao fechar a janela" : "Ask again when closing the window";
    public static string TrayStarting => Portuguese ? "PR Reviewer: iniciando…" : "PR Reviewer: starting…";
    public static string TrayRunning => Portuguese ? "PR Reviewer: rodando" : "PR Reviewer: running";
    public static string TrayFailed => Portuguese ? "PR Reviewer: o servidor não respondeu" : "PR Reviewer: the server did not answer";

    public static string StillRunning => Portuguese
        ? "O PR Reviewer continua rodando aqui na bandeja. Clique no ícone para abrir a janela."
        : "PR Reviewer keeps running here in the tray. Click the icon to open the window.";
}
