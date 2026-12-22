import type { ComponentProps } from "react";
import { Icon, type IconName } from "./icons";

const LOOK = {
  primary: "bg-accent text-accent-fg px-4 font-medium",
  secondary: "border-control bg-surface text-fg border px-4",
  quiet: "text-fg hover:bg-active px-3",
  danger: "border-negative bg-surface text-negative border px-4 font-medium",
} as const;

export type ButtonLook = keyof typeof LOOK;

/** The look alone, for a link that has to look like a button. */
export function buttonClass(look: ButtonLook = "secondary"): string {
  return `inline-flex min-h-target min-w-target max-w-full items-center justify-center gap-2 rounded-control py-2 text-center disabled:opacity-60 ${LOOK[look]}`;
}

export function Button({
  look,
  icon,
  label,
  className = "",
  children,
  ...button
}: {
  look?: ButtonLook;
  icon?: IconName;
  /** Accessible name of a button that shows only its icon. */
  label?: string;
} & ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`${buttonClass(look)} ${className}`}
      {...button}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}
