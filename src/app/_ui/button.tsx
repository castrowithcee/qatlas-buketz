import type { ButtonHTMLAttributes } from "react";
import { Icon, type IconName } from "./icons";

const LOOK = {
  primary: "bg-fg text-bg px-4 font-medium",
  secondary: "border-line bg-surface hover:border-control border px-3",
  quiet: "hover:bg-active px-3",
} as const;

export function Button({
  look = "secondary",
  icon,
  label,
  className = "",
  children,
  ...button
}: {
  look?: keyof typeof LOOK;
  icon?: IconName;
  /** Accessible name of a button that shows only its icon. */
  label?: string;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex max-w-full shrink-0 items-center justify-center gap-2 rounded-md py-1 text-sm disabled:opacity-50 ${LOOK[look]} ${className}`}
      {...button}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}
