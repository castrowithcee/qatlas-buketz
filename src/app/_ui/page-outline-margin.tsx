"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "./button";
import { OUTLINE_PINNED_COOKIE, remember } from "./device-prefs";
import { depthsOf, OutlineList } from "./page-outline-list";
import { useOutline } from "./page-outline-source";

/** Room in rem that the text and the pinned column need together. */
const ROOM = 45;

/** Below that the text needs what the lines would take. */
const TIGHT = 24;

/** Whether there is room for the pinned column, and any at all. Until it is measured there is. */
function useRoom(isShown: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(ROOM);
  useEffect(() => {
    if (!isShown) return;
    const around = ref.current!.parentElement!;
    const observer = new ResizeObserver(() => {
      const { fontSize } = getComputedStyle(document.documentElement);
      setWidth(around.clientWidth / parseFloat(fontSize));
    });
    observer.observe(around);
    return () => observer.disconnect();
  }, [isShown]);
  return { ref, hasRoom: width >= ROOM, isTight: width < TIGHT };
}

const PINNED = new RegExp(`(^|; )${OUTLINE_PINNED_COOKIE}=1(;|$)`);
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The choice of this device. What the server read may be older: the router keeps pages for the way back. */
function usePinned(initial: boolean) {
  const isPinned = useSyncExternalStore(
    subscribe,
    () => PINNED.test(document.cookie),
    () => initial,
  );
  const toggle = () => {
    remember(OUTLINE_PINNED_COOKIE, isPinned ? "0" : "1");
    for (const tell of listeners) tell();
  };
  return { isPinned, toggle };
}

/**
 * The outline at the right edge of a page: a line for each heading, which show the list when pointed at, or the list
 * as a column of its own. Stands behind the text in a row that has room for both. A phone has OutlineButton instead.
 */
export function OutlineMargin({
  isPinned: initial,
}: {
  /** For the first HTML. Without it the list cannot be pinned, and no choice of a device counts. */
  isPinned?: boolean;
}) {
  const { headings, current, jump } = useOutline();
  const isShown = headings.length > 0;
  const { ref, hasRoom, isTight } = useRoom(isShown);
  const { isPinned, toggle } = usePinned(initial ?? false);
  const canPin = initial !== undefined;
  const [isHovered, setHovered] = useState(false);
  const [hasFocus, setFocus] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLButtonElement>(null);
  const isColumn = canPin && isPinned && hasRoom;
  const isOpen = !isColumn && (isHovered || hasFocus);

  function close() {
    // What had the focus is gone. It does not open again, because the focus stays inside.
    if (area.current?.contains(document.activeElement)) lines.current?.focus();
    setHovered(false);
    setFocus(false);
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.isComposing) close();
  });
  useEffect(() => {
    if (!isOpen) return;
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen]);

  if (!isShown) return null;
  const depths = depthsOf(headings);
  return (
    <div
      ref={ref}
      className={`relative shrink-0 max-md:hidden noscript:hidden ${isColumn ? "border-line w-[14.75rem] border-l" : isTight ? "w-4" : "w-[3.25rem]"}`}
    >
      {/* Takes no part in the height of the page. */}
      <div className="absolute inset-0">
        <nav
          aria-label="Inhaltsverzeichnis"
          // The height is what is left of the window below the head of a page.
          className={`sticky top-(--top-bar) z-20 max-h-full ${isColumn ? "h-[calc(100dvh-var(--top-bar))]" : "h-[calc(100dvh-var(--top-bar)-10rem)]"}`}
        >
          <div
            ref={area}
            className={isColumn ? "h-full" : undefined}
            // A finger opens it with a tap on the lines.
            onPointerEnter={(event) =>
              setHovered(event.pointerType !== "touch")
            }
            onPointerLeave={() => setHovered(false)}
            onFocus={({ currentTarget, relatedTarget }) => {
              if (!currentTarget.contains(relatedTarget)) setFocus(true);
            }}
            onBlur={({ currentTarget, relatedTarget }) => {
              if (!currentTarget.contains(relatedTarget)) setFocus(false);
            }}
          >
            {!isColumn && (
              <button
                ref={lines}
                type="button"
                aria-label="Inhaltsverzeichnis zeigen"
                aria-expanded={isOpen}
                className="peer rounded-box min-w-target absolute top-1/2 right-2 flex max-h-[calc(100%-1.5rem)] -translate-y-1/2 flex-col items-end overflow-hidden px-2 py-2"
                onClick={() => {
                  flushSync(() => setFocus(true));
                  area.current
                    ?.querySelector<HTMLElement>("[data-autofocus]")
                    ?.focus();
                }}
              >
                {headings.map(({ id }, index) => {
                  const isCurrent = id === current;
                  const width =
                    Math.max(4, 18 - depths[index]! * 6) + (isCurrent ? 4 : 0);
                  return (
                    // With many headings the lines move together, until they overlap below the current one.
                    <span
                      key={id}
                      data-current={isCurrent ? "" : undefined}
                      className="flex min-h-0 shrink basis-[9px] items-center"
                    >
                      <span
                        style={{ width }}
                        className={`h-[2px] shrink-0 rounded-[2px] ${isCurrent ? "bg-fg relative z-1" : "bg-control"}`}
                      />
                    </span>
                  );
                })}
              </button>
            )}
            {(isColumn || isOpen) && (
              <div
                className={
                  isColumn
                    ? "flex max-h-full flex-col px-2 pt-2"
                    : // It covers the lines, so it shows their focus.
                      "border-line bg-surface rounded-box peer-focus-visible:outline-accent absolute top-1/2 right-2 flex max-h-[min(30rem,100%)] w-[17rem] -translate-y-1/2 flex-col border p-1.5 shadow-lg peer-focus-visible:outline-2"
                }
              >
                <div className="flex shrink-0 items-center justify-between gap-2 pb-1 pl-2">
                  <p className="text-muted text-xs">Auf dieser Seite</p>
                  {canPin && hasRoom && (
                    <Button
                      look="quiet"
                      icon={isPinned ? "pinOff" : "pin"}
                      label={isPinned ? "Nicht mehr anheften" : "Anheften"}
                      onClick={toggle}
                    />
                  )}
                </div>
                <OutlineList
                  className={`min-h-0 overflow-y-auto overscroll-contain ${isColumn ? "pb-5" : ""}`}
                  onJump={(id) => {
                    jump(id);
                    // On a touch screen the cursor moves without the focus.
                    if (area.current?.contains(document.activeElement)) close();
                  }}
                />
              </div>
            )}
          </div>
        </nav>
      </div>
    </div>
  );
}
