"use client";

import { useId } from "react";
import { DescriptionTip } from "./description-tip";
import { Icon } from "./icons";

/** Beside the name of a field with a description: shows it on hover, focus and tap. */
export function FieldDescription({
  name,
  text,
}: {
  name: string;
  text: string;
}) {
  const id = useId();
  return (
    <DescriptionTip text={text} tap className="flex shrink-0 noscript:hidden">
      <button
        type="button"
        aria-label={`Beschreibung: ${name}`}
        aria-describedby={id}
        className="text-muted hover:text-fg min-h-target rounded-control flex min-w-6 items-center justify-center pointer-coarse:min-w-11"
      >
        <Icon name="callout" className="size-3.5" />
      </button>
      <span id={id} hidden>
        {text}
      </span>
    </DescriptionTip>
  );
}
