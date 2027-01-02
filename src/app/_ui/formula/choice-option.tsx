import type { ComponentProps } from "react";
import { Icon } from "../icons";
import { choiceItem } from "../menu";
import type { Choice } from "./suggest";

/** A row of a listbox. The focus stays where somebody writes, which names the active one. */
export function ChoiceOption({
  choice,
  isActive,
  className = "",
  ...option
}: { choice: Choice; isActive: boolean } & ComponentProps<"div">) {
  return (
    <div
      role="option"
      aria-selected={isActive}
      className={`${choiceItem} flex-wrap gap-y-0 ${className}`}
      {...option}
    >
      <span className="flex max-w-full items-center gap-2">
        <Icon name={choice.icon} className="text-accent size-3.5" />
        <span className="min-w-0 wrap-anywhere">{choice.label}</span>
      </span>
      <span className="text-faint ml-auto max-w-full truncate text-xs">
        {choice.detail}
      </span>
    </div>
  );
}
