"use client";

import { useOptimistic, useTransition } from "react";
import type { Locale } from "@/i18n/locales";
import { Segmented } from "./choice";
import { saveLanguageAction } from "./language-actions";

export function LanguageSwitch({
  label,
  options,
  current,
}: {
  label: string;
  options: { id: Locale; label: string }[];
  current: Locale;
}) {
  const [chosen, setChosen] = useOptimistic(current);
  const [isSaving, startSaving] = useTransition();
  return (
    <Segmented
      label={label}
      compact
      name="language"
      value={chosen}
      options={options}
      disabled={isSaving}
      onChange={(id) =>
        startSaving(async () => {
          setChosen(id);
          await saveLanguageAction(id);
        })
      }
    />
  );
}
