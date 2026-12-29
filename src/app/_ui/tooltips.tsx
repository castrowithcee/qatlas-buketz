"use client";

import { useEffect } from "react";
import { placeBox } from "./place-box";

/** How long a mouse rests before the first explanation shows. */
const DELAY = 400;
/** So long after one was left with the mouse, the next one shows at once. */
const SWITCH = 300;

/**
 * Shows the `data-tip` of what the mouse rests on or the keyboard focuses. It is for the eye only: what it says beyond
 * the name of an element has to be in its description or in text for screen readers as well.
 */
export function Tooltips() {
  useEffect(showTooltips, []);
  return null;
}

export function showTooltips(): () => void {
  let box: HTMLDivElement | undefined;
  let anchor: Element | null = null;
  let pending: Element | null = null;
  /** Closed by a press or Escape: it stays closed while the mouse is on it. */
  let dismissed: Element | null = null;
  let isByFocus = false;
  let leftAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const observer = new MutationObserver(follow);

  function hide() {
    clearTimeout(timer);
    pending = null;
    observer.disconnect();
    if (anchor && !isByFocus) leftAt = Date.now();
    anchor = null;
    isByFocus = false;
    box?.remove();
  }

  function show(element: Element, byFocus: boolean) {
    hide();
    const text = element.getAttribute("data-tip");
    if (!text || !element.isConnected) return;
    if (!box) {
      box = document.createElement("div");
      box.className = "tip";
      box.popover = "manual";
      box.setAttribute("aria-hidden", "true");
    }
    anchor = element;
    isByFocus = byFocus;
    box.textContent = text;
    // Beside the body, which is watched, and above open dialogs and popovers by the top layer.
    document.documentElement.append(box);
    box.showPopover?.();
    place();
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-tip"],
    });
  }

  function place() {
    if (!anchor || !box) return;
    // At the edge it would wrap before it is measured.
    box.style.left = box.style.top = "0px";
    const { left, width, top, bottom } = anchor.getBoundingClientRect();
    const centred = left + (width - box.offsetWidth) / 2;
    placeBox(box, { left: centred, top, bottom }, "above");
  }

  function follow() {
    const text = anchor?.isConnected && anchor.getAttribute("data-tip");
    if (!text) return hide();
    box!.textContent = text;
    place();
  }

  const tipOf = (target: EventTarget | null) =>
    target instanceof Element ? target.closest("[data-tip]") : null;

  function dismiss(element: Element | null) {
    dismissed = element;
    hide();
    leftAt = -Infinity;
  }

  const listeners = {
    pointerover(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      const element = tipOf(event.target);
      if (element !== dismissed) dismissed = null;
      if (element && [anchor, pending, dismissed].includes(element)) return;
      // What the keyboard opened stays while the mouse is over nothing with an explanation.
      if (!element) return isByFocus ? undefined : hide();
      if ((anchor && !isByFocus) || Date.now() - leftAt < SWITCH) {
        return show(element, false);
      }
      hide();
      pending = element;
      timer = setTimeout(() => show(element, false), DELAY);
    },
    pointerout(event: PointerEvent) {
      // The mouse left the window.
      if (!event.relatedTarget && !isByFocus) hide();
    },
    pointerdown(event: PointerEvent) {
      dismiss(tipOf(event.target));
    },
    focusin({ target }: FocusEvent) {
      const element = tipOf(target);
      if (element && (target as Element).matches(":focus-visible")) {
        show(element, true);
      } else if (isByFocus) hide();
    },
    focusout() {
      if (isByFocus) hide();
    },
    keydown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      dismiss(anchor ?? pending);
    },
    // Focusing may scroll the element into view: then the explanation goes along.
    scroll: () => (isByFocus ? place() : hide()),
    resize: () => (isByFocus ? place() : hide()),
  };

  const entries = Object.entries(listeners) as [string, EventListener][];
  // On the window and capturing: nothing below can keep an event from here.
  for (const [type, listener] of entries) {
    window.addEventListener(type, listener, true);
  }
  return () => {
    hide();
    for (const [type, listener] of entries) {
      window.removeEventListener(type, listener, true);
    }
  };
}
