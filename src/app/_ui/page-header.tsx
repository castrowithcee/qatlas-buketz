import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./icons";

/** Title of a page with its menu directly behind it and its main action at the right edge. */
export function PageHeader({
  title,
  icon,
  menu,
  action,
  back,
}: {
  title: string;
  /** Decorative sign before the title. */
  icon?: ReactNode;
  menu?: ReactNode;
  /** A `Button` with `compact` shows only its icon on a phone. */
  action?: ReactNode;
  /** Way back on a phone, where there is no sidebar. */
  back?: { href: string; label: string };
}) {
  return (
    <header className="flex min-h-9 min-w-0 items-center gap-2">
      {back && (
        <Link
          href={back.href}
          aria-label={back.label}
          className="text-muted rounded-control -ml-3 flex size-11 shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="chevron" className="size-5 rotate-90" />
        </Link>
      )}
      {icon && (
        <span aria-hidden="true" className="flex shrink-0">
          {icon}
        </span>
      )}
      <h1 className="min-w-0 text-xl leading-[1.625rem] font-[650] tracking-tight break-words">
        {title}
      </h1>
      {menu}
      {action && <div className="ml-auto shrink-0 pl-2">{action}</div>}
    </header>
  );
}
