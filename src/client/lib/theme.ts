import { useCallback, useEffect, useState } from "react";

/**
 * Color mode. The user's choice is a preference ("system" follows the OS);
 * the resolved theme is written to <html data-theme="light|dark">.
 *
 * index.html runs the same resolution inline before first paint so there is
 * no flash of the wrong theme — keep STORAGE_KEY and CHROME in sync with it.
 */
export type ThemePreference = "system" | "light" | "dark";
export type Theme = "light" | "dark";

export const THEME_PREFERENCES: ThemePreference[] = ["system", "light", "dark"];

const STORAGE_KEY = "repo-syncer:theme";
const QUERY = "(prefers-color-scheme: dark)";
/** Browser UI color (mobile address bar) per theme — matches --sidebar-bg. */
const CHROME: Record<Theme, string> = { light: "#f2f2ee", dark: "#000000" };

function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function writePreference(pref: ThemePreference) {
  try {
    if (pref === "system") window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the choice still applies for this visit.
  }
}

function resolve(pref: ThemePreference): Theme {
  if (pref !== "system") return pref;
  return window.matchMedia(QUERY).matches ? "dark" : "light";
}

function apply(theme: Theme) {
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  // Suppress per-element transitions so the switch is a single clean frame.
  root.classList.add("theme-switching");
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", CHROME[theme]);
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => root.classList.remove("theme-switching")));
}

export function useTheme(): { preference: ThemePreference; theme: Theme; setPreference: (pref: ThemePreference) => void } {
  const [preference, setPreferenceState] = useState<ThemePreference>(readPreference);
  const [theme, setTheme] = useState<Theme>(() => resolve(preference));

  useEffect(() => {
    const update = () => {
      const next = resolve(preference);
      setTheme(next);
      apply(next);
    };
    update();
    if (preference !== "system") return;
    const media = window.matchMedia(QUERY);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [preference]);

  // Keep other open tabs in step.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) setPreferenceState(readPreference());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setPreference = useCallback((pref: ThemePreference) => {
    writePreference(pref);
    setPreferenceState(pref);
  }, []);

  return { preference, theme, setPreference };
}
