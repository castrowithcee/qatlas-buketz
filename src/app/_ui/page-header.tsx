import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { Icon } from "./icons";

type HeaderLink = {
  href: string;
  label: string;
  /** For a way that the page goes itself, without loading anything. */
  onClick?: (event: MouseEvent) => void;
  /** False for an address that nothing may load ahead of time. */
  prefetch?: false;
};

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
  level = 1,
}: {
  title: string;
  /** Below a place, where its name leads back to it. */
  titleHref?: string;
  /** The content has a title, which then is the heading of the page instead of this one. */
  hasOwnTitle?: boolean;
  /** What the page belongs to, before its title. A phone has `back` instead. */
  crumb?: HeaderLink;
  /** Shown in place of the title, such as the field that renames. */
  titleField?: ReactNode;
  /** Sign before the title, decorative unless it can be used. */
  icon?: ReactNode;
  menu?: ReactNode;
  /** A `Button` with `compact` shows only its icon on a phone. */
  action?: ReactNode;
  /** Way back on a phone, where there is no sidebar. */
  back?: HeaderLink;
  /** 2 for a part of a page that has its title above. */
  level?: 1 | 2;
}) {
  const Title = hasOwnTitle ? "p" : (`h${level}` as const);
  return (
    <header className="@container min-w-0">
      {/* With large text on a phone the parts need more than one line. */}
      <div className="flex min-h-9 min-w-0 items-center gap-2 @max-[16rem]:flex-wrap">
        {back && (
          <Link
            href={back.href}
            prefetch={back.prefetch}
            aria-label={back.label}
            onClick={back.onClick}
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
              prefetch={crumb.prefetch}
              className="hover:text-fg min-h-target inline-flex items-center"
            >
              {crumb.label}
            </Link>
            <span aria-hidden="true">/</span>
          </p>
        )}
        {icon && <span className="flex shrink-0">{icon}</span>}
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
