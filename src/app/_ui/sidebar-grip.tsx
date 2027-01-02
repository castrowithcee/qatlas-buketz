"use client";

import { useTranslations } from "next-intl";
import { useRef, type KeyboardEvent } from "react";
import { clampWidth, SIDEBAR_WIDTH } from "./device-prefs";

const STEP = 16;

/** The right edge of the sidebar, to drag or to move with the arrow keys. */
export function SidebarGrip({
  width,
  onResize,
  onDone,
}: {
  width: number;
  onResize: (width: number) => void;
  /** The width to remember. */
  onDone: (width: number) => void;
}) {
  const t = useTranslations("frame");
  const dragged = useRef<number | null>(null);
  function done() {
    if (dragged.current === null) return;
    onDone(dragged.current);
    dragged.current = null;
  }
  function onKeyDown(event: KeyboardEvent) {
    const next = {
      ArrowLeft: width - STEP,
      ArrowRight: width + STEP,
      Home: SIDEBAR_WIDTH.min,
      End: SIDEBAR_WIDTH.max,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onResize(clampWidth(next));
    onDone(clampWidth(next));
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("sidebarWidth")}
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_WIDTH.min}
      aria-valuemax={SIDEBAR_WIDTH.max}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // No text selection while dragging.
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragged.current = width;
      }}
      onPointerMove={(event) => {
        if (dragged.current === null) return;
        // The sidebar starts at the left edge; its width is in units of the text size.
        const root = parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        dragged.current = clampWidth((event.clientX / (root || 16)) * 16);
        onResize(dragged.current);
      }}
      onPointerUp={done}
      onLostPointerCapture={done}
      className="hover:after:bg-accent focus-visible:after:bg-accent absolute inset-y-0 right-0 hidden w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:right-[3px] after:w-0.5 focus-visible:outline-none md:block"
    />
  );
}
