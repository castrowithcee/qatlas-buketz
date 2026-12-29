import { useEffect, type RefObject } from "react";
import { axisOf, takeTouch } from "../touch";

const HOLD_MS = 400;
const NO_HOLD =
  "a, button:not([data-hold]), input, textarea, [popover], dialog";

/**
 * A finger that rests on a row opens the menu of the row, by the button for it in `data-row-menu`, once it
 * is lifted. Text is marked with a menu entry instead. A button with `data-hold` takes its click all the same.
 */
export function useHold(area: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = area.current!;
    let from = { x: 0, y: 0 };
    let row: Element | null = null;
    let isHeld = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(timer);
      row = null;
      isHeld = false;
    };
    const onDown = (event: PointerEvent) => {
      end();
      const target = event.target as Element;
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      if (target.closest(NO_HOLD)) return;
      row = target.closest("[data-row]");
      from = { x: event.clientX, y: event.clientY };
      if (row) timer = setTimeout(() => (isHeld = takeTouch()), HOLD_MS);
    };
    const onMove = (event: PointerEvent) => {
      // A mouse may move meanwhile.
      if (event.pointerType !== "touch") return;
      const { clientX, clientY } = event;
      if (!isHeld && axisOf(clientX - from.x, clientY - from.y)) end();
    };
    // Otherwise a click would follow, which closes the menu again.
    const onTouchEnd = (event: TouchEvent) => {
      const button =
        isHeld &&
        row?.querySelector<HTMLElement>(
          '[data-row-menu] [aria-haspopup="menu"]',
        );
      if (isHeld && event.cancelable) event.preventDefault();
      end();
      if (button) setTimeout(() => button.click());
    };
    const onContextMenu = (event: Event) => {
      if (row) event.preventDefault();
    };
    element.addEventListener("pointerdown", onDown);
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointercancel", end);
    // Not from React, whose listeners are passive.
    element.addEventListener("touchend", onTouchEnd, { passive: false });
    element.addEventListener("contextmenu", onContextMenu);
    return () => {
      end();
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointercancel", end);
      element.removeEventListener("touchend", onTouchEnd);
      element.removeEventListener("contextmenu", onContextMenu);
    };
  }, [area]);
}
