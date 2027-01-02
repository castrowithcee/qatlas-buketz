"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { Icon, type IconName } from "./icons";
import { usePathAhead } from "./page-loading/ahead";
import { PublicMark } from "./public-mark";

export type TabItem = {
  title: string;
  href: string;
  /** Added to the address, not part of the comparison with the current one. */
  query?: string;
  /** Shows this sign alone, at the right edge; the title stays the accessible name. */
  icon?: IconName;
  /** A globe behind the title: something there can be read by everybody. */
  isPublic?: boolean;
};

/** Links between sibling pages. The entry with the longest address around the current one is marked. */
export function TabNav({
  label,
  items,
  current,
  isBelow = false,
  className = "",
  prefetch,
}: {
  label: string;
  items: TabItem[];
  /** Path of the shown page, where the address may name another one. */
  current?: string;
  /** A second row below another one, a little smaller. */
  isBelow?: boolean;
  className?: string;
  /** False: nothing is loaded ahead of time. */
  prefetch?: false;
}) {
  const address = usePathname();
  const ahead = usePathAhead();
  const pathname = current ?? ahead ?? address;
  const active = items
    .filter(({ href }) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  const list = useRef<HTMLUListElement>(null);
  // Scrolls the list alone; scrollIntoView would move the page as well.
  useEffect(() => {
    const box = list.current!;
    const link = box.querySelector<HTMLElement>("[aria-current]");
    if (!link) return;
    box.scrollLeft +=
      link.getBoundingClientRect().left -
      box.getBoundingClientRect().left -
      (box.clientWidth - link.offsetWidth) / 2;
  }, [active?.href]);
  const link = (item: TabItem) => (
    <Link
      href={item.href + (item.query ?? "")}
      prefetch={prefetch}
      aria-current={
        item === active ? (pathname === item.href ? "page" : "true") : undefined
      }
      aria-label={item.icon && item.title}
      data-tip={item.icon && item.title}
      className={`text-muted hover:text-fg aria-[current]:border-fg aria-[current]:text-fg min-h-target min-w-target flex items-center justify-center border-b-2 border-transparent py-2 whitespace-nowrap focus-visible:-outline-offset-2 aria-[current]:font-semibold max-md:min-h-11 ${isBelow ? "text-[0.8125rem]" : "max-md:text-sm"}`}
    >
      {item.icon ? <Icon name={item.icon} /> : item.title}
      {item.isPublic && (
        <span className="ml-1.5 inline-flex">
          <PublicMark />
        </span>
      )}
    </Link>
  );
  return (
    <nav
      aria-label={label}
      className={`border-line flex min-w-0 gap-2 border-b ${className}`}
    >
      <ul
        ref={list}
        className={`-mb-px flex min-w-0 flex-1 [scrollbar-width:none] overflow-x-auto ${isBelow ? "gap-4" : "gap-[1.125rem] max-md:gap-3"}`}
      >
        {items
          .filter((item) => !item.icon)
          .map((item) => (
            <li key={item.href} className="shrink-0">
              {link(item)}
            </li>
          ))}
      </ul>
      {items
        .filter((item) => item.icon)
        .map((item) => (
          <div key={item.href} className="-mb-px flex shrink-0">
            {link(item)}
          </div>
        ))}
    </nav>
  );
}
