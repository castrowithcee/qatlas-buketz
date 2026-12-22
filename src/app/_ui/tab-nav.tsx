"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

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
  return (
    <nav aria-label={label}>
      <ul className="border-line flex flex-wrap border-b">
        {items.map((item) => (
          <li key={item.href} className="max-w-full">
            <Link
              href={item.href + (item.query ?? "")}
              aria-current={
                item === active
                  ? pathname === item.href
                    ? "page"
                    : "true"
                  : undefined
              }
              className="hover:bg-active aria-[current]:border-accent min-h-target min-w-target flex items-center justify-center border-b-4 border-transparent px-3 py-1 text-sm break-words aria-[current]:font-semibold"
            >
              {item.title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
