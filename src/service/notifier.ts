import { spawn } from "node:child_process";

export type Toast = { title: string; body: string; url: string };

export type Notifier = { readonly kind: "windows" | "none"; show: (toast: Toast) => void };

const POWERSHELL_APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

const SCRIPT = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
  "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null",
  "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
  "$xml.LoadXml($env:PR_REVIEWER_TOAST)",
  "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:PR_REVIEWER_APP_ID).Show($toast)",
].join("; ");

export function toastXml(toast: Toast): string {
  return (
    `<toast activationType="protocol" launch="${escape(toast.url)}">` +
    `<visual><binding template="ToastGeneric"><text>${escape(toast.title)}</text><text>${escape(toast.body)}</text></binding></visual>` +
    "</toast>"
  );
}

export function windowsNotifier(): Notifier {
  return {
    kind: "windows",
    show: (toast) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], {
        env: { ...process.env, PR_REVIEWER_TOAST: toastXml(toast), PR_REVIEWER_APP_ID: POWERSHELL_APP_ID },
        windowsHide: true,
        stdio: "ignore",
      });
      child.on("error", () => undefined);
    },
  };
}

export const noNotifier: Notifier = { kind: "none", show: () => undefined };

export function createNotifier(platform: NodeJS.Platform = process.platform): Notifier {
  return platform === "win32" ? windowsNotifier() : noNotifier;
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
