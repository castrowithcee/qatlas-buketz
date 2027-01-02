"use client";

import { useTranslations } from "next-intl";
import type { NavEntry } from "./nav-entries";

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
