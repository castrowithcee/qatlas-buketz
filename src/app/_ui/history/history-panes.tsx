"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Up to this width only one of the two is shown. */
const WIDE = "hidden @min-[53.75rem]:block";

/** The list and beside it the comparison. Where there is no room for both, one covers the other. */
export function HistoryPanes({
  isComparing,
  list,
  label = "Vergleich",
  children,
}: {
  /** Of the second part. */
  label?: string;
  /** Whether somebody chose what is compared. */
  isComparing: boolean;
  list: ReactNode;
  children: ReactNode;
}) {
  const entries = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement>(null);
  const wasComparing = useRef(isComparing);
  useEffect(() => {
    if (wasComparing.current === isComparing) return;
    wasComparing.current = isComparing;
    // What had the focus is hidden now, and the place in the list with it.
    if (!isComparing) opener.current?.focus();
    else if (getComputedStyle(entries.current!).display === "none") {
      panel.current!.focus();
    }
  }, [isComparing]);
  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)] @min-[53.75rem]:grid-cols-2">
      <div
        ref={entries}
        className={isComparing ? WIDE : undefined}
        onClickCapture={({ target }) => {
          opener.current = (target as Element).closest<HTMLElement>("a");
        }}
      >
        {list}
      </div>
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={label}
        className={`border-line outline-none @min-[53.75rem]:border-l ${isComparing ? "" : WIDE}`}
      >
        <div className="flex flex-col gap-3 p-4 pb-10 md:px-6 @min-[53.75rem]:sticky @min-[53.75rem]:top-(--top-bar) @min-[53.75rem]:max-h-[calc(100dvh-var(--top-bar))] @min-[53.75rem]:overflow-y-auto">
          {children}
        </div>
      </section>
    </div>
  );
}
