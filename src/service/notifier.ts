import { spawn } from "node:child_process";

export type Toast = { title: string; body: string; url: string };

export type Notifier = { readonly kind: "windows" | "none"; show: (toast: Toast) => void };

const POWERSHELL_APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

export const DESKTOP_APP_ID_VARIABLE = "PR_REVIEWER_TOAST_APP_ID";
export const DESKTOP_LINK_VARIABLE = "PR_REVIEWER_LINK_BASE";
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9.\-_]{0,127}$/;
const LINK_BASE = /^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9._~\-/]*$/;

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

export function windowsNotifier(appId: string = POWERSHELL_APP_ID): Notifier {
  return {
    kind: "windows",
    show: (toast) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], {
        env: { ...process.env, PR_REVIEWER_TOAST: toastXml(toast), PR_REVIEWER_APP_ID: appId },
        windowsHide: true,
        stdio: "ignore",
      });
      child.on("error", () => undefined);
    },
  };
}

export const noNotifier: Notifier = { kind: "none", show: () => undefined };

export function createNotifier(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Notifier {
  if (platform !== "win32") return noNotifier;
  const appId = env[DESKTOP_APP_ID_VARIABLE];
  return windowsNotifier(appId !== undefined && APP_ID.test(appId) ? appId : POWERSHELL_APP_ID);
}

export function notificationLinkBase(port: number, env: NodeJS.ProcessEnv = process.env): string {
  const base = env[DESKTOP_LINK_VARIABLE];
  return base !== undefined && LINK_BASE.test(base) ? base.replace(/\/+$/, "") : `http://127.0.0.1:${port}`;
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
