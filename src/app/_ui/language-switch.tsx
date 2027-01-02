"use client";

import { useOptimistic, useTransition } from "react";
import type { Locale } from "@/i18n/locales";
import { Segmented } from "./choice";
import { saveLanguageAction } from "./language-actions";
import { offerUndo } from "./undo";

export function LanguageSwitch({
  label,
  options,
  current,
  failed,
}: {
  label: string;
  options: { id: Locale; label: string }[];
  current: Locale;
  /** Said when the choice could not be kept. */
  failed: string;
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
          const isKept = await saveLanguageAction(id).catch(() => false);
          if (!isKept) offerUndo({ text: failed, failed: true });
        })
      }
    />
  );
}
