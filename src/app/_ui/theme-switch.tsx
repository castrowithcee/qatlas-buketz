"use client";

import { useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore } from "react";
import { classifyPath } from "@/lib/auth/routes";
import { Segmented } from "./choice";
import { THEME_COOKIE, themeColor, themeOf, type Theme } from "./theme";

/** Tells the other tabs that the cookie changed. */
export const THEME_CHANNEL = "qatlas-one-theme";
const APPLIED = "qatlas-one:theme";

function apply(theme: Theme) {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const system = meta.getAttribute("media")?.includes("dark")
      ? "dark"
      : "light";
    meta.setAttribute("content", themeColor(theme, system));
  }
  dispatchEvent(new Event(APPLIED));
}

export function applyStoredTheme() {
  // Pages for people without an account read nothing of whoever opens them: they stay with the system.
  if (["public-share", "guest-board"].includes(classifyPath(location.pathname)))
    return;
  const found = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${THEME_COOKIE}=`));
  apply(themeOf(found?.slice(THEME_COOKIE.length + 1)));
}

/** Follows a choice made elsewhere. Belongs into the root layout, once. */
export function ThemeSync() {
  useEffect(() => {
    const channel = new BroadcastChannel(THEME_CHANNEL);
    channel.onmessage = applyStoredTheme;
    // A page restored from the back/forward cache missed the message.
    addEventListener("pageshow", applyStoredTheme);
    return () => {
      channel.close();
      removeEventListener("pageshow", applyStoredTheme);
    };
  }, []);
  return null;
}

function subscribe(listener: () => void) {
  addEventListener(APPLIED, listener);
  return () => removeEventListener(APPLIED, listener);
}

export function chooseTheme(theme: Theme) {
  const age = theme === "system" ? 0 : 31_536_000;
  document.cookie = `${THEME_COOKIE}=${theme}; Path=/; Max-Age=${age}; SameSite=Lax`;
  apply(theme);
  const channel = new BroadcastChannel(THEME_CHANNEL);
  channel.postMessage(null);
  channel.close();
}

/** The chosen theme; `initial` until the page is hydrated. */
export function useTheme(initial: Theme): Theme {
  return useSyncExternalStore(
    subscribe,
    () => themeOf(document.documentElement.dataset.theme),
    () => initial,
  );
}

/** `initial` is what the server read from the cookie. */
export function ThemeSwitch({
  initial,
  name = "theme",
  compact,
}: {
  initial: Theme;
  name?: string;
  /** Below a heading of its own. */
  compact?: boolean;
}) {
  const t = useTranslations("frame.theme");
  const theme = useTheme(initial);
  return (
    <Segmented
      label={t("label")}
      compact={compact}
      name={name}
      value={theme}
      options={[
        { id: "system", label: t("system") },
        { id: "light", label: t("light") },
        { id: "dark", label: t("dark") },
      ]}
      onChange={chooseTheme}
    />
  );
}
