import { useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "system";

const KEY = "queueless_theme";

export function getStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // ignore storage errors
  }
  return "system";
}

export function applyTheme(mode: ThemeMode): void {
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const isDark = mode === "dark" || (mode === "system" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(getStoredTheme);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // ignore storage errors
    }
    applyTheme(next);
  };

  useEffect(() => {
    applyTheme(mode);
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq || mode !== "system") return;
    const handler = () => applyTheme("system");
    mq.addEventListener?.("change", handler);
    return () => mq.removeEventListener?.("change", handler);
  }, [mode]);

  return { mode, setMode };
}
