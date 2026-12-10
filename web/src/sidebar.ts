const KEY = "sidebarCollapsed";

export function storedSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

export function storeSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(KEY, String(collapsed));
  } catch {
    void 0;
  }
}
