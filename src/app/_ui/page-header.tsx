import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./icons";

/** Title of a page with its menu directly behind it and its main action at the right edge. */
export function PageHeader({
  title,
  titleHref,
  hasOwnTitle = false,
  crumb,
  icon,
  menu,
  action,
  back,
  titleField,
}: {
  title: string;
  /** Below a place, where its name leads back to it. */
  titleHref?: string;
  /** The content has a title, which then is the heading of the page instead of this one. */
  hasOwnTitle?: boolean;
  /** What the page belongs to, before its title. A phone has `back` instead. */
  crumb?: { href: string; label: string };
  /** Shown in place of the title, such as the field that renames. */
  titleField?: ReactNode;
  /** Decorative sign before the title. */
  icon?: ReactNode;
  menu?: ReactNode;
  /** A `Button` with `compact` shows only its icon on a phone. */
  action?: ReactNode;
  /** Way back on a phone, where there is no sidebar. */
  back?: { href: string; label: string };
}) {
  const Title = hasOwnTitle ? "p" : "h1";
  return (
    <header className="@container min-w-0">
      {/* With large text on a phone the parts need more than one line. */}
      <div className="flex min-h-9 min-w-0 items-center gap-2 @max-[16rem]:flex-wrap">
        {back && (
          <Link
            href={back.href}
            aria-label={back.label}
            data-edge-back
            className="text-muted rounded-control -ml-3 flex size-[44px] shrink-0 items-center justify-center md:hidden"
          >
            <Icon name="back" className="size-5" />
          </Link>
        )}
        {crumb && (
          <p className="text-muted flex shrink-0 items-center gap-1.5 text-sm max-md:hidden">
            <Link
              href={crumb.href}
              className="hover:text-fg min-h-target inline-flex items-center"
            >
              {crumb.label}
            </Link>
            <span aria-hidden="true">/</span>
          </p>
        )}
        {icon && (
          <span aria-hidden="true" className="flex shrink-0">
            {icon}
          </span>
        )}
        {titleField ?? (
          <Title className="max-w-full min-w-0 text-xl leading-[1.625rem] font-[650] tracking-tight break-words">
            {titleHref ? <Link href={titleHref}>{title}</Link> : title}
          </Title>
        )}
        {menu}
        {action && <div className="ml-auto shrink-0 pl-2">{action}</div>}
      </div>
    </header>
  );
}
