"use client";

import {
  createContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { wayBack } from "./edge-back";
import { Icon, type IconName } from "./icons";
import {
  followTouch,
  PHONE,
  reducedMotion,
  scrollsSideways,
  type Beginning,
  type Gesture,
  type Motion,
} from "./touch";

/** Travel to the right from which lifting the finger does it. */
export const FIRES = 88;
/** From there on the row follows only slowly. */
const RIGHT_END = 110;
/** Speed to the left that opens the buttons after a short way, too. */
const FAST = 0.6;
const SETTLE_MS = 160;

export const rightOffset = (dx: number) =>
  Math.max(0, dx > RIGHT_END ? RIGHT_END + (dx - RIGHT_END) / 4 : dx);
/** `width`: of the buttons that a row pulled to the left shows. */
export const leftOffset = (dx: number, width: number) =>
  Math.min(0, dx < -width ? -width + (dx + width) / 4 : dx);
export const staysOpen = (
  { dx, vx }: Pick<Motion, "dx" | "vx">,
  width: number,
) => dx <= -width * 0.45 || (dx < 0 && vx < -FAST);

export type SwipeAction = {
  icon: IconName;
  /** One word, what it does now. */
  label: string;
  run: () => void;
};

type Shown =
  | { side: "right"; row: HTMLElement; action: SwipeAction }
  /** `remove`: the word on the button that deletes, null without one. */
  | { side: "left"; row: HTMLElement; remove: string | null };

/** The row was pulled: a menu that fills itself on its first use has to know its items now. */
export const RowPulled = createContext(false);

const ROW = "[data-task-row], [data-drag-row], tr, li";
/** In a row, what a finger uses in another way. */
const OWN =
  "input, textarea, select, [contenteditable], [popover], dialog, [data-swipe-layer]";
const BUTTON =
  "flex min-w-[4.75rem] flex-col items-center justify-center gap-[3px] px-1";

const menuButton = (place: Element | null) =>
  place?.querySelector<HTMLElement>("button[aria-haspopup=menu]");
const removal = (place: Element | null) =>
  [
    ...(place?.querySelectorAll<HTMLElement>(
      "[role=menuitem][data-danger]:not(:disabled)",
    ) ?? []),
  ].at(-1);

/** Closes the row whose buttons are shown. There is one at a time. */
let closeOpen: (() => void) | null = null;

/** The last word of the item, such as "Entfernen" for "Aus der Gruppe entfernen…". */
export function removalWord(text: string): string {
  const word = text
    .replace(/[…\s]+$/, "")
    .split(/\s+/)
    .at(-1)!;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Lets the row it stands in be swiped with a finger on a phone. To the right it does `right`, the
 * most frequent action. To the left it shows two buttons: "Mehr" opens the menu among `children`,
 * the other one does what the item of that menu does which destroys something. What the menu does
 * not have, the row does not offer either.
 *
 * `right` needs a way without the gesture, and one to take it back: see offerUndo.
 */
export function RowSwipe({
  right,
  children,
}: {
  right?: SwipeAction;
  /** The menu of the row, if it has one. */
  children?: ReactNode;
}) {
  const place = useRef<HTMLSpanElement>(null);
  const layer = useRef<HTMLElement>(null);
  const latest = useRef(right);
  const close = useRef(() => {});
  const [isPulled, setPulled] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => {
    latest.current = right;
  });

  useEffect(() => {
    const own = place.current!;
    const row = own.closest<HTMLElement>(ROW)!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closedByTap = false;

    const put = (x: number, isAnimated: boolean) => {
      row.style.transition =
        isAnimated && !reducedMotion() ? `transform ${SETTLE_MS}ms` : "";
      row.style.transform = x === 0 ? "" : `translateX(${x}px)`;
    };
    const release = () => {
      clearTimeout(timer);
      document.removeEventListener("touchstart", onElsewhere, true);
      if (closeOpen === back) closeOpen = null;
    };
    const clear = () => {
      release();
      put(0, false);
      row.parentElement?.style.removeProperty("overflow-x");
    };
    const back = () => {
      release();
      put(0, true);
      timer = setTimeout(() => {
        clear();
        setShown(null);
      }, SETTLE_MS);
    };
    const onElsewhere = ({ target }: Event) => {
      if (layer.current?.contains(target as Node)) return;
      closedByTap = row.contains(target as Node);
      back();
    };
    // That tap only closes, it does not open what the row leads to.
    const onEnd = (event: Event) => {
      if (closedByTap && event.type === "touchend" && event.cancelable) {
        event.preventDefault();
      }
      closedByTap = false;
    };

    const begin = ({ target, x, axis, dx }: Beginning): Gesture | null => {
      if (axis !== "across" || !window.matchMedia(PHONE).matches) return null;
      const other = target.closest(OWN);
      if (other && row.contains(other)) return null;
      if (scrollsSideways(target)) return null;
      let next: Shown;
      if (dx > 0) {
        const action = latest.current;
        if (!action || wayBack(target, x)) return null;
        next = { side: "right", row, action };
      } else {
        if (!menuButton(own)) return null;
        flushSync(() => setPulled(true));
        const item = removal(own);
        next = {
          side: "left",
          row,
          remove: item ? removalWord(item.textContent) : null,
        };
      }
      closeOpen?.();
      release();
      // What the row uncovers must not make the page wider.
      row.parentElement!.style.overflowX = "clip";
      flushSync(() => setShown(next));
      if (next.side === "right") {
        const { action } = next;
        return {
          move({ dx }) {
            put(rightOffset(dx), false);
            layer.current?.toggleAttribute("data-ready", dx >= FIRES);
          },
          end(motion) {
            back();
            if (motion && motion.dx >= FIRES) action.run();
          },
        };
      }
      const width = [...layer.current!.children].reduce(
        (sum, button) => sum + ((button as HTMLElement).offsetWidth || 76),
        0,
      );
      return {
        move: ({ dx }) => put(leftOffset(dx, width), false),
        end(motion) {
          if (!motion || !staysOpen(motion, width)) return back();
          put(-width, true);
          closeOpen = back;
          document.addEventListener("touchstart", onElsewhere, {
            capture: true,
            passive: true,
          });
        },
      };
    };

    close.current = back;
    const stop = followTouch(row, begin);
    row.addEventListener("touchend", onEnd);
    row.addEventListener("touchcancel", onEnd);
    return () => {
      stop();
      clear();
      row.removeEventListener("touchend", onEnd);
      row.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  // A cell in a table, so that the markup stays valid.
  const Layer = shown?.row.tagName === "TR" ? "td" : "div";
  return (
    <span ref={place} className="contents">
      <RowPulled value={isPulled}>{children}</RowPulled>
      {shown &&
        createPortal(
          <Layer
            ref={(element: HTMLElement | null) => {
              layer.current = element;
            }}
            // The menu and the buttons of the row offer the same.
            aria-hidden="true"
            data-swipe-layer={shown.side}
            // A held entry would open its menu.
            onPointerDown={(event) => event.stopPropagation()}
            className={`text-swipe-fg absolute inset-y-0 flex w-full p-0 text-xs font-semibold select-none ${
              shown.side === "right"
                ? "bg-swipe data-ready:bg-swipe-positive right-full justify-end"
                : `left-full ${shown.remove ? "bg-swipe-negative" : "bg-swipe"}`
            }`}
          >
            {shown.side === "right" ? (
              <span className={`${BUTTON} min-w-26!`}>
                <Icon name={shown.action.icon} className="size-5" />
                {shown.action.label}
              </span>
            ) : (
              <>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => {
                    close.current();
                    // After the event: the browser closes on it what is open.
                    setTimeout(() => menuButton(place.current)?.click());
                  }}
                  className={`bg-swipe ${BUTTON}`}
                >
                  <Icon name="more" className="size-5" />
                  Mehr
                </button>
                {shown.remove && (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      close.current();
                      removal(place.current)?.click();
                    }}
                    className={BUTTON}
                  >
                    <Icon name="trash" className="size-5" />
                    {shown.remove}
                  </button>
                )}
              </>
            )}
          </Layer>,
          shown.row,
        )}
    </span>
  );
}
