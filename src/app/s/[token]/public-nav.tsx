"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/app/_ui/icons";

/**
 * The pages of a share: a column from tablet width on, on a phone behind "Seiten". Without
 * JavaScript the list is always there.
 */
export function PublicNav({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const list = useRef<HTMLElement>(null);
  const id = useId();

  // Among thousands of pages the open one is in view. Only the list moves, not the page.
  useEffect(() => {
    const nav = list.current!;
    const current = nav.querySelector("[aria-current]");
    if (!current) return;
    const [seen, own] = [nav, current].map((it) => it.getBoundingClientRect());
    if (own!.top < seen!.top || own!.bottom > seen!.bottom) {
      nav.scrollTop += own!.top - seen!.top - seen!.height / 3;
    }
  }, [isOpen]);

  return (
    <div className="min-w-0 md:sticky md:top-0">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={id}
        className="min-h-target rounded-control flex w-full items-center gap-2 font-semibold md:hidden noscript:hidden"
        onClick={() => setOpen(!isOpen)}
      >
        <Icon name="menu" />
        Seiten
      </button>
      <nav
        ref={list}
        id={id}
        aria-label="Seiten"
        className={`max-h-[60dvh] overflow-y-auto md:max-h-dvh md:py-1 ${isOpen ? "" : "[@media(scripting:enabled)]:max-md:hidden"}`}
      >
        {children}
      </nav>
    </div>
  );
}
