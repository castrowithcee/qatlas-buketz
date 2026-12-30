import type { ReactNode } from "react";
import { Button } from "./button";
import { Icon } from "./icons";

const TONE = {
  neutral: "bg-raise text-muted",
  positive: "bg-positive-soft text-positive",
  notice: "bg-notice-soft text-notice",
  negative: "bg-negative-soft text-negative",
  accent: "bg-accent-soft text-accent",
} as const;

export type ChipTone = keyof typeof TONE;

/** A short value such as a state. The text carries the meaning, the tone supports it. */
export function Chip({
  tone = "neutral",
  children,
}: {
  tone?: ChipTone;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex min-h-5 max-w-full items-center rounded-[0.3125rem] px-[0.4375rem] text-xs leading-4 font-[550] break-words ${TONE[tone]}`}
    >
      {children}
    </span>
  );
}

/** A set filter: the control that changes it, given as children, and beside it what removes it. */
export function FilterChip({
  removeLabel,
  onRemove,
  children,
}: {
  removeLabel: string;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <span className="border-control rounded-control flex max-w-full shrink-0 items-center border text-sm">
      {children}
      <Button
        look="quiet"
        aria-label={removeLabel}
        data-tip={removeLabel}
        className="px-1.5!"
        onClick={onRemove}
      >
        <Icon name="close" className="size-3" />
      </Button>
    </span>
  );
}
