"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Segmented } from "./choice";
import { THEME_COOKIE, themeColor, themeOf, type Theme } from "./theme";

/** Tells the other tabs that the cookie changed. */
export const THEME_CHANNEL = "buketz-theme";
const APPLIED = "buketz:theme";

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

function applyStored() {
  const found = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${THEME_COOKIE}=`));
  apply(themeOf(found?.slice(THEME_COOKIE.length + 1)));
}

/** Follows a choice made elsewhere. Belongs into the root layout, once. */
export function ThemeSync() {
  useEffect(() => {
    const channel = new BroadcastChannel(THEME_CHANNEL);
    channel.onmessage = applyStored;
    // A page restored from the back/forward cache missed the message.
    addEventListener("pageshow", applyStored);
    return () => {
      channel.close();
      removeEventListener("pageshow", applyStored);
    };
  }, []);
  return null;
}

function subscribe(listener: () => void) {
  addEventListener(APPLIED, listener);
  return () => removeEventListener(APPLIED, listener);
}

function choose(theme: Theme) {
  const age = theme === "system" ? 0 : 31_536_000;
  document.cookie = `${THEME_COOKIE}=${theme}; Path=/; Max-Age=${age}; SameSite=Lax`;
  apply(theme);
  const channel = new BroadcastChannel(THEME_CHANNEL);
  channel.postMessage(null);
  channel.close();
}

/** `initial` is what the server read from the cookie. */
export function ThemeSwitch({ initial }: { initial: Theme }) {
  const theme = useSyncExternalStore(
    subscribe,
    () => themeOf(document.documentElement.dataset.theme),
    () => initial,
  );
  return (
    <Segmented
      label="Farbschema"
      name="theme"
      value={theme}
      options={[
        { id: "system", label: "Wie das System" },
        { id: "light", label: "Hell" },
        { id: "dark", label: "Dunkel" },
      ]}
      onChange={choose}
    />
  );
}
