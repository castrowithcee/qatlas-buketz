import Link from "next/link";
import type { ReactNode } from "react";

/** Lines of settings or of things of the own account, separated by rules. */
export function SettingsList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <ul
      aria-label={label}
      className="border-rule divide-rule divide-y border-y"
    >
      {children}
    </ul>
  );
}

export function SettingsRow({
  icon,
  title,
  action,
  actionClass = "shrink-0",
  href,
  children,
}: {
  /** Decorative, before the title. */
  icon?: ReactNode;
  title: string;
  /** At the right edge; with large text on a phone below. */
  action?: ReactNode;
  /** Of the box around the action, for one with a width of its own. */
  actionClass?: string;
  /** The row leads there, from its title. */
  href?: string;
  /** Below the title. */
  children?: ReactNode;
}) {
  return (
    <li
      className={`flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 py-2 ${href ? "hover:bg-raise relative" : ""}`}
    >
      {icon && (
        <span aria-hidden="true" className="text-muted flex shrink-0">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-sm font-semibold break-words">
          {href ? (
            // Stretched over the row; the action lies above it.
            <Link href={href} className="after:absolute after:inset-0">
              {title}
            </Link>
          ) : (
            title
          )}
        </p>
        <div className="text-muted flex flex-col text-[0.8125rem] wrap-anywhere">
          {children}
        </div>
      </div>
      {action && (
        <div className={`relative ml-auto max-w-full ${actionClass}`}>
          {action}
        </div>
      )}
    </li>
  );
}
