"use client";

import { useId, useState, type ReactNode } from "react";
import { Icon } from "@/app/_ui/icons";

/** The services without trouble: always open on a wide screen, behind a button on a phone. */
export function RunningServices({
  summary,
  children,
}: {
  summary: string;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const list = useId();
  return (
    <>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={list}
        onClick={() => setOpen(!isOpen)}
        className="flex min-h-12 w-full items-center gap-2 px-3.5 text-left text-sm font-[550] md:hidden noscript:hidden"
      >
        <Icon name="check" className="text-positive size-4" />
        <span className="flex-1">{summary}</span>
        <Icon
          name="chevron"
          className={`text-muted size-3.5 ${isOpen ? "" : "-rotate-90"}`}
        />
      </button>
      <ul
        id={list}
        aria-label="Zustand der Dienste"
        className={`grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-x-4.5 gap-y-3 px-3.5 pt-1 pb-4 md:grid md:p-4.5 noscript:grid ${isOpen ? "grid" : "hidden"}`}
      >
        {children}
      </ul>
    </>
  );
}
