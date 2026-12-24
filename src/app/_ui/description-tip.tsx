"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { placeBox } from "./place-box";

/** Long enough for the pointer to cross the gap to the box. */
const LEAVE_MS = 150;

/**
 * Shows a text beside the menu button inside while the pointer is over it or the keyboard is on it.
 * The button names the text for screen readers itself, so the box here is hidden from them.
 */
export function DescriptionTip({
  text,
  className,
  tap = false,
  children,
}: {
  /** Without one it only wraps. */
  text?: string;
  className?: string;
  /** A press shows the text instead of hiding it, for a button that does nothing else. */
  tap?: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [isOpen, setOpen] = useState(false);
  const trigger = () => root.current!.querySelector("button")!;

  function show() {
    clearTimeout(leaving.current);
    // The open menu shows the text itself.
    if (text && trigger().getAttribute("aria-expanded") !== "true") {
      setOpen(true);
    }
  }
  function hide() {
    clearTimeout(leaving.current);
    setOpen(false);
  }
  useEffect(() => () => clearTimeout(leaving.current), []);
  useEffect(() => {
    if (!isOpen) return;
    box.current!.showPopover?.();
    placeBox(box.current!, trigger().getBoundingClientRect());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    // Not every touch browser focuses a tapped button, so losing the focus does not tell.
    const onPress = (event: Event) => {
      if (!root.current!.contains(event.target as Node)) hide();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPress);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("pointerdown", onPress);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
    };
  }, [isOpen]);

  return (
    <span
      ref={root}
      className={className}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") show();
      }}
      onPointerLeave={() => {
        leaving.current = setTimeout(hide, LEAVE_MS);
      }}
      onFocus={(event) => {
        if (
          event.target === trigger() &&
          event.target.matches(":focus-visible")
        ) {
          show();
        }
      }}
      onBlur={hide}
      onClick={tap ? show : hide}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !isOpen) return;
        // A sheet around it stays open.
        event.stopPropagation();
        event.preventDefault();
        hide();
      }}
    >
      {children}
      {text && isOpen && (
        <span
          ref={box}
          popover="manual"
          role="tooltip"
          aria-hidden="true"
          className="border-line bg-surface text-fg rounded-box fixed m-0 max-w-[min(18.125rem,calc(100vw-1rem))] overflow-y-auto border px-2.5 py-2 text-left text-sm font-normal break-words whitespace-pre-wrap shadow-lg"
        >
          {text}
        </span>
      )}
    </span>
  );
}
