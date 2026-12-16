"use client";

import { useSyncExternalStore } from "react";
import { Segmented } from "./choice";

type Theme = "system" | "light" | "dark";
const KEY = "buketz.theme";
const CHANGED = "buketz:theme";

/** Runs before the first paint, otherwise a fixed theme flashes in the system colours. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem("${KEY}");if(t)document.documentElement.dataset.theme=t}catch{}`;

function subscribe(listener: () => void) {
  addEventListener(CHANGED, listener);
  return () => removeEventListener(CHANGED, listener);
}

export function ThemeSwitch() {
  const theme = useSyncExternalStore(
    subscribe,
    () => (document.documentElement.dataset.theme as Theme) ?? "system",
    () => "system" as Theme,
  );
  function choose(next: Theme) {
    if (next === "system") {
      localStorage.removeItem(KEY);
      delete document.documentElement.dataset.theme;
    } else {
      localStorage.setItem(KEY, next);
      document.documentElement.dataset.theme = next;
    }
    dispatchEvent(new Event(CHANGED));
  }
  return (
    <Segmented
      label="Farbschema"
      showLabel
      value={theme}
      options={[
        { id: "system", label: "System" },
        { id: "light", label: "Hell" },
        { id: "dark", label: "Dunkel" },
      ]}
      onChange={choose}
    />
  );
}
