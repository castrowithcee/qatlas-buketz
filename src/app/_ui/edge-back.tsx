"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { followTouch, PHONE, scrollsSideways } from "./touch";

/** Further out the gestures of the system begin. */
const FROM = 20;
const TO = 56;
/** Travel from which lifting the finger goes back. */
export const GOES_BACK = 72;

export const isAtEdge = (x: number) => x >= FROM && x < TO;

/** The visible way back that a swipe to the right from there takes, if it takes one. */
export function wayBack(target: Element, x: number): HTMLElement | null {
  if (!isAtEdge(x) || !window.matchMedia(PHONE).matches) return null;
  if (target.closest("input, textarea, select, [popover], [data-no-edge-back]"))
    return null;
  if (scrollsSideways(target, true)) return null;
  // A sheet that covers the page has its own way back or none.
  const dialog = target.closest("dialog");
  return (
    [
      ...(dialog ?? document).querySelectorAll<HTMLElement>("[data-edge-back]"),
    ].findLast(
      (one) =>
        one.closest("dialog") === dialog &&
        one.getClientRects().length > 0 &&
        // The way back within an app on a page counts only there.
        (one.closest("[data-live-app]")?.contains(target) ?? true),
    ) ?? null
  );
}

/**
 * On a phone, a swipe from the left edge does what the way back on the page does. The button or link
 * for that is marked with `data-edge-back`, the last one counts. Areas with movements of their own,
 * such as a drawing surface or a calendar, are marked with `data-no-edge-back`.
 * An arrow follows the finger. Once in the frame of the app.
 */
export function EdgeBack() {
  /** What it is shown in: a modal sheet lies above all of the page. */
  const [host, setHost] = useState<Element | null>(null);
  const arrow = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      followTouch(
        document,
        ({ target, x, axis, dx }) => {
          const back = axis === "across" && dx > 0 ? wayBack(target, x) : null;
          if (!back) return null;
          setHost(back.closest("dialog") ?? document.body);
          return {
            move({ dx }) {
              const sign = arrow.current;
              if (!sign) return;
              const way = Math.min(64, Math.max(0, dx * 0.7));
              sign.style.transform = `translateX(${way - 52}px)`;
              sign.toggleAttribute("data-ready", dx >= GOES_BACK);
            },
            end(motion) {
              setHost(null);
              if (motion && motion.dx >= GOES_BACK) back.click();
            },
          };
        },
        true,
      ),
    [],
  );
  if (!host) return null;
  return createPortal(
    <div
      ref={arrow}
      aria-hidden="true"
      data-edge-arrow
      style={{ transform: "translateX(-52px)" }}
      className="bg-surface text-muted data-ready:bg-accent data-ready:text-accent-fg pointer-events-none fixed top-[calc(50%-1.375rem)] left-0 z-50 flex size-11 items-center justify-center rounded-full shadow-lg"
    >
      <Icon name="back" className="size-5" />
    </div>,
    host,
  );
}
