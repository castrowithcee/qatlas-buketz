/*
 * The colour scheme chosen on this device. It is kept in a cookie, so that the server renders
 * <html> and the theme-color tags right away: nothing flashes and no inline script is needed.
 */

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = "qatlas-one-theme";

/** --bg of globals.css; the browser chrome cannot read it from there. */
export const THEME_COLORS = { light: "#ffffff", dark: "#15171b" } as const;

export const themeOf = (value: string | undefined): Theme =>
  THEMES.find((theme) => theme === value) ?? "system";

/** The theme-color for a system that shows `system`, under the chosen theme. */
export const themeColor = (theme: Theme, system: "light" | "dark") =>
  THEME_COLORS[theme === "system" ? system : theme];
