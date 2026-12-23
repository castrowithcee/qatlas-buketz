import type { ReactNode } from "react";

const TONE = {
  neutral: "bg-raise text-muted",
  positive: "bg-positive-soft text-positive",
  notice: "bg-notice-soft text-notice",
  negative: "bg-negative-soft text-negative",
  accent: "bg-accent-soft text-accent",
} as const;

/** A short value such as a state. The text carries the meaning, the tone supports it. */
export function Chip({
  tone = "neutral",
  children,
}: {
  tone?: keyof typeof TONE;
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
