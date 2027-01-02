"use client";

import { useTranslations } from "next-intl";
import type { NavEntry } from "./nav-entries";
import type { SettingsEntry } from "./settings-nav";

/** The titles of entries in the language of the page. */
export function useNavTitles() {
  const t = useTranslations("frame.nav");
  return {
    title: ({ id }: NavEntry) => t(`${id}.title`),
    short: ({ id, hasShort }: NavEntry) =>
      hasShort && (id === "tasks" || id === "personal")
        ? t(`${id}.short`)
        : undefined,
  };
}

/** The title of an area of a settings frame. */
export function useSettingsTitle() {
  const t = useTranslations("frame.settingsNav");
  return (id: SettingsEntry["id"]) => t(id);
}
