"use client";

import { useEffect, useRef, type RefObject } from "react";
import { followTouch, reducedMotion, type Motion } from "./touch";

/** Travel from which lifting the finger closes, and from which it does so in a quick movement. */
const FAR = 90;
const QUICK = 24;
const QUICK_SPEED = 0.5;

const SETTLE_MS = 160;
/** How long closing may take, such as going back in the history, before what is still open returns. */
const CLOSING_MS = 500;

export const closesBy = ({ dy, vy }: Pick<Motion, "dy" | "vy">) =>
  dy >= FAR || (dy >= QUICK && vy > QUICK_SPEED);

/** Whether the finger pulls the sheet and not something in it: nothing there is scrolled down. */
function pulls(sheet: HTMLElement, target: Element, y: number): boolean {
  // One inside of this one has its own, and above its edge is the backdrop.
  if (target.closest("dialog, [popover]") !== sheet) return false;
  if (y < sheet.getBoundingClientRect().top) return false;
  if (target.closest("input, textarea, select")) return false;
  for (let one = target; ; one = one.parentElement!) {
    if (one.scrollTop > 0) return false;
    if (one === sheet) return true;
    if (getComputedStyle(one).touchAction === "none") return false;
  }
}

/**
 * While `query` matches, a dialog or popover at the bottom of the window can be pulled down. That
 * does the same as its close button. If it is still open then, for example with a question about
 * what was entered, it comes back.
 */
export function usePullDown(
  sheet: RefObject<HTMLElement | null>,
  onClose: () => void,
  query: string,
  /** Whether it is there and can be used so. */
  isActive = true,
) {
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => {
    const element = sheet.current;
    if (!isActive || !element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const put = (transform: string, isAnimated: boolean) => {
      element.style.transition =
        isAnimated && !reducedMotion() ? `transform ${SETTLE_MS}ms` : "";
      element.style.transform = transform;
    };
    const close = () => {
      latest.current();
      const isGone = element.getClientRects().length === 0;
      if (isGone || reducedMotion()) return put("", false);
      timer = setTimeout(() => put("", true), CLOSING_MS);
    };
    const stop = followTouch(element, ({ target, y, axis, dy }) => {
      if (axis !== "along" || dy <= 0 || !window.matchMedia(query).matches) {
        return null;
      }
      if (!pulls(element, target, y)) return null;
      clearTimeout(timer);
      return {
        move: ({ dy }) => put(`translateY(${Math.max(0, dy)}px)`, false),
        end(motion) {
          if (!motion || !closesBy(motion)) return put("", true);
          if (reducedMotion()) return close();
          put("translateY(100%)", true);
          timer = setTimeout(close, SETTLE_MS);
        },
      };
    });
    return () => {
      stop();
      clearTimeout(timer);
      put("", false);
    };
  }, [sheet, query, isActive]);
}

/** The sign that a sheet can be pulled. */
export function PullHandle({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`bg-control h-1 w-9 shrink-0 rounded-full ${className}`}
    />
  );
}
