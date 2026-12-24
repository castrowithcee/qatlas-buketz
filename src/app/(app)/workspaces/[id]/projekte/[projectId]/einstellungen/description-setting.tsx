"use client";

import { TextSetting, type SettingPlace } from "@/app/_ui/setting";
import { SafeMarkdown } from "../aufgaben/markdown";

/** The Markdown of a project with a preview. On its own, because a page cannot hand over the preview. */
export function DescriptionSetting(
  props: SettingPlace & { value: string; maxLength: number },
) {
  return (
    <TextSetting
      {...props}
      setting="description"
      label="Beschreibung"
      lines={4}
      preview={(text) => <SafeMarkdown>{text}</SafeMarkdown>}
    />
  );
}
