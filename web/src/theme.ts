import { createContext, useContext } from "react";

export type ThemeName = "dark" | "light";

export const ThemeContext = createContext<{ theme: ThemeName; setTheme: (theme: ThemeName) => void }>({
  theme: "dark",
  setTheme: () => {},
});

export function useThemeName(): { theme: ThemeName; setTheme: (theme: ThemeName) => void } {
  return useContext(ThemeContext);
}

export function storedTheme(): ThemeName {
  try {
    return window.localStorage.getItem("theme") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function applyTheme(theme: ThemeName): void {
  try {
    window.localStorage.setItem("theme", theme);
  } catch {
    void 0;
  }
  document.documentElement.dataset["theme"] = theme;
}
