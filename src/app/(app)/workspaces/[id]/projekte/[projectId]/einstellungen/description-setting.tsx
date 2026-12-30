"use client";

import type { TargetTitle } from "@/lib/pages/content-titles";
import { TextSetting, type SettingPlace } from "@/app/_ui/setting";
import { SafeMarkdown } from "../aufgaben/markdown";

/** The Markdown of a project with a preview. On its own, because a page cannot hand over the preview. */
export function DescriptionSetting({
  shortIds,
  ...props
}: SettingPlace & {
  value: string;
  maxLength: number;
  /** What those in the stored text lead to. */
  shortIds: TargetTitle[];
}) {
  return (
    <TextSetting
      {...props}
      setting="description"
      label="Beschreibung"
      lines={4}
      placeholder="Tippe, um eine Beschreibung zu ergänzen."
      preview={(text) => (
        <SafeMarkdown shortIds={shortIds}>{text}</SafeMarkdown>
      )}
    />
  );
}
