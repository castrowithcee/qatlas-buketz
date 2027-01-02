"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { CONTENT_ID } from "../content-id";
import { Icon } from "../icons";
import { LibraryIcon, LookTile } from "../symbol";

export type AppBarPage = {
  id: string;
  name: string;
  /** Of the library, null without one. */
  icon: string | null;
  href: string;
};

const TAB =
  "text-muted hover:bg-hover hover:text-fg aria-[current]:bg-active aria-[current]:text-fg rounded-control flex min-h-9 items-center gap-2 px-2.5 whitespace-nowrap focus-visible:-outline-offset-2 aria-[current]:font-semibold max-md:min-h-11 pointer-coarse:min-h-11";

/** The way to the pages of an app: to their addresses, or with `onOpen` in place. Nothing for a single one. */
export function AppPages({
  pages,
  current,
  onOpen,
  isPlain = false,
  className,
}: {
  pages: (Omit<AppBarPage, "href"> & { href?: string })[];
  /** The id of the page that is shown. */
  current: string | undefined;
  onOpen?: (pageId: string) => void;
  /** Whether each page is loaded as a whole, and only once somebody asks for it. */
  isPlain?: boolean;
  className: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  // Scrolls the list alone; scrollIntoView would move the page as well.
  useEffect(() => {
    const box = list.current;
    const tab = box?.querySelector<HTMLElement>("[aria-current]");
    if (!box || !tab) return;
    box.scrollLeft +=
      tab.getBoundingClientRect().left -
      box.getBoundingClientRect().left -
      (box.clientWidth - tab.offsetWidth) / 2;
  }, [current]);
  if (pages.length < 2) return null;
  return (
    <nav aria-label="Seiten der App" className={className}>
      <ul
        ref={list}
        className="flex min-w-0 [scrollbar-width:none] gap-1 overflow-x-auto"
      >
        {pages.map(({ id, name, icon, href }) => {
          const tab = {
            "aria-current": id === current ? ("page" as const) : undefined,
            className: TAB,
            children: (
              <>
                {icon && <LibraryIcon name={icon} />}
                {name}
              </>
            ),
          };
          return (
            <li key={id} className="shrink-0">
              {href === undefined ? (
                <button type="button" onClick={() => onOpen?.(id)} {...tab} />
              ) : isPlain ? (
                <a href={href} {...tab} />
              ) : (
                <Link prefetch={false} href={href} {...tab} />
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The head of an app: the way out, what it is called and the way to its pages, unless there is but one. It stands in
 * place of everything that Qatlas One has around its own pages.
 */
export function AppBar({
  name,
  icon,
  color,
  leaveTo,
  pages,
  current,
  isPlain,
  children,
}: {
  name: string;
  icon: string | null;
  /** #rrggbb */
  color: string | null;
  /** Somewhere that the account may see, null for whoever has nothing but this app. */
  leaveTo: string | null;
  pages: AppBarPage[];
  /** The id of the page that is shown. */
  current: string | undefined;
  /** As in AppPages. */
  isPlain?: boolean;
  /** What there is to do beside its pages, at the end. */
  children?: ReactNode;
}) {
  return (
    <>
      <a
        href={`#${CONTENT_ID}`}
        className="bg-surface text-fg border-control rounded-control min-h-target fixed -top-40 left-2 z-20 inline-flex items-center border px-4 underline focus:top-[calc(env(safe-area-inset-top)+0.5rem)]"
      >
        Zum Inhalt springen
      </a>
      <header className="border-line bg-bg flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b pt-[calc(env(safe-area-inset-top)+0.375rem)] pr-[calc(env(safe-area-inset-right)+0.625rem)] pb-1.5 pl-[calc(env(safe-area-inset-left)+0.625rem)] md:min-h-14 md:flex-nowrap">
        {leaveTo !== null && (
          <Link
            href={leaveTo}
            prefetch={false}
            aria-label="App verlassen"
            data-tip="App verlassen"
            className="text-muted hover:bg-hover hover:text-fg rounded-control flex size-[32px] min-h-0! min-w-0! shrink-0 items-center justify-center max-md:size-[44px] pointer-coarse:size-[44px]"
          >
            <Icon name="back" />
          </Link>
        )}
        <span className="flex min-w-0 items-center gap-2 max-md:flex-1 md:max-w-[40%]">
          <LookTile
            kind="base"
            name={name}
            look={{ icon, color, image: null }}
            fallback="appWindow"
          />
          <span className="min-w-0 text-base leading-5 font-semibold wrap-anywhere">
            {name}
          </span>
        </span>
        <AppPages
          pages={pages}
          current={current}
          isPlain={isPlain}
          className="min-w-0 max-md:order-last max-md:w-full md:flex-1"
        />
        {children && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {children}
          </div>
        )}
      </header>
    </>
  );
}
