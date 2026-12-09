export const THEME_STORAGE_KEY = "reeprov.os.theme";
export type OsTheme = "dark" | "light";

export function parseTheme(value: string | null | undefined): OsTheme {
  return value === "light" ? "light" : "dark";
}

export function applyThemeClass(theme: OsTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.classList.toggle("light", theme === "light");
  document.documentElement.dataset.theme = theme;
}

export function persistTheme(theme: OsTheme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // presentation preference only
  }
  applyThemeClass(theme);
}

export function readStoredTheme(): OsTheme {
  try {
    return parseTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
}
