"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { buttonClass } from "../button";
import { Icon } from "../icons";

/**
 * The histories that this tab opened with HistoryLink. What lies before them is where they were
 * opened, such as a task beside a view with its filters, which has no address of its own.
 */
const opened = new Set<string>();

/** To the history, in the head of what it is about. In a sheet and on a phone only a sign. */
export function HistoryLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      title="Verlauf"
      onClick={() => opened.add(href)}
      className={`${buttonClass("quiet", "compact")} in-[dialog]:size-[32px] in-[dialog]:min-h-0 in-[dialog]:min-w-0 in-[dialog]:shrink-0 in-[dialog]:p-0 in-[dialog]:max-md:size-[44px] in-[dialog]:pointer-coarse:size-[44px]`}
    >
      <Icon name="history" />
      <span className="in-[dialog]:sr-only max-md:sr-only">Verlauf</span>
    </Link>
  );
}

/** Leads back to where the history was opened, or to its object if it was opened by its address. */
export function HistoryBack({
  href,
  label,
  className,
  children,
}: {
  /** Of the object. */
  href: string;
  /** Accessible name of a link that shows only a sign. */
  label?: string;
  className: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className={className}
      onClick={(event) => {
        const { button, metaKey, ctrlKey, shiftKey, altKey } = event;
        if (button !== 0 || metaKey || ctrlKey || shiftKey || altKey) return;
        if (!opened.has(pathname)) return;
        event.preventDefault();
        router.back();
      }}
    >
      {children}
    </Link>
  );
}
