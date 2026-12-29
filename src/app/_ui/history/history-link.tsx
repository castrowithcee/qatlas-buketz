"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { buttonClass } from "../button";
import { Icon } from "../icons";
import { useOpenAs } from "../open-as";

/**
 * The histories that this tab opened with HistoryLink, and whether from an item over a view. What
 * lies before them is where they were opened.
 */
const opened = new Map<string, boolean>();

/** For other links after which `HistoryBack` leads back to where they were, not to a fixed address. */
export const rememberOpened = (href: string) => void opened.set(href, false);

/** To the history, in the head of what it is about. In a narrow head and on a phone only a sign. */
export function HistoryLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      data-tip="Verlauf"
      onClick={({ currentTarget }) =>
        opened.set(href, currentTarget.closest("dialog") !== null)
      }
      className={`${buttonClass("quiet", "compact")} in-data-narrow:size-[32px] in-data-narrow:min-h-0 in-data-narrow:min-w-0 in-data-narrow:shrink-0 in-data-narrow:p-0 in-data-narrow:max-md:size-[44px] in-data-narrow:pointer-coarse:size-[44px]`}
    >
      <Icon name="history" />
      <span className="in-data-narrow:sr-only max-md:sr-only">Verlauf</span>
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
  const { backOver } = useOpenAs();
  return (
    <Link
      href={href}
      aria-label={label}
      data-tip={label}
      data-edge-back
      className={className}
      onClick={(event) => {
        const { button, metaKey, ctrlKey, shiftKey, altKey } = event;
        if (button !== 0 || metaKey || ctrlKey || shiftKey || altKey) return;
        const wasOver = opened.get(pathname);
        if (wasOver === undefined) return;
        event.preventDefault();
        if (wasOver) backOver(href);
        else router.back();
      }}
    >
      {children}
    </Link>
  );
}
