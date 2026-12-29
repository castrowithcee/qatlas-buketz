import { Children, type ComponentProps } from "react";
import { Icon, type IconName } from "./icons";

const LOOK = {
  primary: "border border-accent bg-accent text-accent-fg hover:brightness-95",
  secondary: "border border-control bg-bg text-fg hover:bg-raise",
  // No border of its own, so that a caller can add one.
  quiet: "text-muted hover:bg-hover hover:text-fg",
  danger: "border border-control bg-bg text-negative hover:bg-raise",
} as const;

const SHAPE = {
  text: "min-h-target min-w-target px-3 py-1",
  // In pixels, here and on a phone: with large text they would take the room of the words.
  square: "size-[32px] min-h-0 min-w-0 shrink-0 pointer-coarse:size-[44px]",
  compact:
    "min-h-target min-w-target px-3 py-1 max-md:size-[44px] max-md:min-h-0 max-md:min-w-0 max-md:shrink-0 max-md:rounded-[0.6875rem] max-md:p-0",
} as const;

export type ButtonLook = keyof typeof LOOK;

/**
 * The look alone, for a link that has to look like a button. A "compact" link hides its text on a
 * phone with `max-md:sr-only`.
 */
export function buttonClass(
  look: ButtonLook = "secondary",
  shape: keyof typeof SHAPE = "text",
): string {
  return `inline-flex max-w-full items-center justify-center gap-[0.4375rem] rounded-control text-center font-[550] disabled:opacity-60 ${SHAPE[shape]} ${LOOK[look]}`;
}

export function Button({
  look,
  icon,
  label,
  compact = false,
  className = "",
  children,
  ...button
}: {
  look?: ButtonLook;
  icon?: IconName;
  /** Accessible name of a button that shows only its icon. */
  label?: string;
  /** A phone shows the icon alone; the text stays the accessible name. */
  compact?: boolean;
} & ComponentProps<"button">) {
  const square = icon && label && Children.toArray(children).length === 0;
  return (
    <button
      type="button"
      aria-label={label}
      // A caller's own title, still left in some files, would show beside it.
      data-tip={button.title ? undefined : label}
      className={`${buttonClass(look, square ? "square" : compact ? "compact" : "text")} ${className}`}
      {...button}
    >
      {icon && <Icon name={icon} />}
      {compact ? <span className="max-md:sr-only">{children}</span> : children}
    </button>
  );
}
