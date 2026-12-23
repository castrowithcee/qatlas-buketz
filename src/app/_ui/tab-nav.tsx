"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export type TabItem = {
  title: string;
  href: string;
  /** Added to the address, not part of the comparison with the current one. */
  query?: string;
};

/** Links between sibling pages. The entry with the longest address around the current one is marked. */
export function TabNav({
  label,
  items,
  current,
}: {
  label: string;
  items: TabItem[];
  /** Path of the shown page, where the address may name another one. */
  current?: string;
}) {
  const address = usePathname();
  const pathname = current ?? address;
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
  return (
    <nav aria-label={label} className="border-line min-w-0 border-b">
      <ul
        ref={list}
        className="-mb-px flex [scrollbar-width:none] gap-[1.125rem] overflow-x-auto max-md:gap-[1.375rem]"
      >
        {items.map((item) => (
          <li key={item.href} className="shrink-0">
            <Link
              href={item.href + (item.query ?? "")}
              aria-current={
                item === active
                  ? pathname === item.href
                    ? "page"
                    : "true"
                  : undefined
              }
              className="text-muted hover:text-fg aria-[current]:border-fg aria-[current]:text-fg min-h-target min-w-target flex items-center justify-center border-b-2 border-transparent py-2 whitespace-nowrap focus-visible:-outline-offset-2 aria-[current]:font-semibold max-md:min-h-11 max-md:text-[0.9375rem]"
            >
              {item.title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
