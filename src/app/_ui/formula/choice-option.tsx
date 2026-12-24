import type { ComponentProps } from "react";
import { Icon } from "../icons";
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
      className={`aria-selected:bg-active aria-selected:outline-accent hover:bg-hover min-h-target flex cursor-pointer flex-wrap items-center gap-x-2 rounded-[0.375rem] px-2 py-0.5 text-sm -outline-offset-2 aria-selected:outline-2 ${className}`}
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
