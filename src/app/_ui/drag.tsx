"use client";

import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Icon } from "./icons";

/**
 * Moving entries between lists with mouse, pen or finger. The markup says what takes part, so
 * server rendered rows work: a list is `data-drag-list="id"`, an entry in it `data-drag-item="id"`
 * and it is picked up at its `DragHandle`. `data-drag-more` marks a list that continues beyond
 * what is shown, `data-drag-whole` one whose order is fixed, so that only the list is chosen. It is
 * never the only way: the page offers the same moves without dragging.
 *
 * In a tree the lists lie inside their entries. The part of an entry without them is then marked
 * `data-drag-row`, and with `data-drag-nest` on the lists an entry can be dropped into another one.
 */

export type Drop = {
  item: string;
  list: string;
  /** The entry shown directly before it, null at the front and in a list taken as a whole. */
  after: string | null;
  /** Dropped into the entry named by list, to the end of what lies in it. */
  into?: true;
};

/** How many of the entries, given by their vertical middle, stand before the pointer. */
export const dropIndex = (middles: number[], y: number) =>
  middles.filter((middle) => middle < y).length;

/** Where the entry lands; null when that is where it already is. */
export function dropOf(
  list: { id: string; items: string[]; more: boolean },
  item: string,
  index: number,
): (Drop & { index: number }) | null {
  const others = list.items.filter((one) => one !== item);
  const own = list.items.indexOf(item);
  // Behind the last shown entry of a longer list, a newcomer would drop out of sight.
  const last =
    own < 0 && list.more ? Math.max(0, others.length - 1) : others.length;
  const at = Math.min(index, last);
  if (at === own) return null;
  return {
    item,
    list: list.id,
    after: at === 0 ? null : others[at - 1]!,
    index: at,
  };
}

/** Pointer travel before a press counts as dragging. */
const THRESHOLD = 4;
/** Distance to the edge of the window or area at which it scrolls along. */
const EDGE = 64;
/** Pointer travel towards a side before the area scrolls there: a handle may lie at its edge. */
const SIDEWAYS = 16;

/** A line between two entries, or with a height the outline of a whole list. */
type Mark = { left: number; top: number; width: number; height?: number };
export type Found<T> = { drop: T; mark: Mark };

const rowOf = (item: Element) =>
  (
    item.querySelector(":scope > [data-drag-row]") ?? item
  ).getBoundingClientRect();

/** The drop below the pointer and the mark that shows it. */
function locate(
  area: HTMLElement,
  item: string,
  x: number,
  y: number,
): Found<Drop> | null {
  // Lists scrolled out of the area lie below what is beside it.
  const { left, right } = area.getBoundingClientRect();
  if (x < left || x > right) return null;
  const hit = [
    ...area.querySelectorAll<HTMLElement>("[data-drag-list]"),
  ].filter((one) => {
    const box = one.getBoundingClientRect();
    return (
      box.height > 0 &&
      x >= box.left &&
      x <= box.right &&
      y >= box.top &&
      y <= box.bottom
    );
  });
  // The innermost of nested lists.
  const element = hit.findLast((one) => hit[0]!.contains(one));
  // An entry does not go into itself.
  if (element && !element.closest(`[data-drag-item="${CSS.escape(item)}"]`)) {
    const box = element.getBoundingClientRect();
    const items = [
      ...element.querySelectorAll<HTMLElement>("[data-drag-item]"),
    ].filter((one) => one.closest("[data-drag-list]") === element);
    if (element.dataset.dragWhole !== undefined) {
      if (items.some((one) => one.dataset.dragItem === item)) return null;
      return {
        drop: { item, list: element.dataset.dragList!, after: null },
        mark: {
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
        },
      };
    }
    const others = items.filter((one) => one.dataset.dragItem !== item);
    const rects = others.map(rowOf);
    if (element.dataset.dragNest !== undefined) {
      const at = rects.findIndex(
        ({ top, height }) => y > top + height / 4 && y < top + (height * 3) / 4,
      );
      if (at >= 0) {
        const list = others[at]!.dataset.dragItem!;
        const now = area
          .querySelector(`[data-drag-item="${CSS.escape(item)}"]`)
          ?.closest<HTMLElement>("[data-drag-list]");
        if (now?.dataset.dragList === list) return null;
        const { left, top, width, height } = rects[at]!;
        return {
          drop: { item, list, after: null, into: true },
          mark: { left, top, width, height },
        };
      }
    }
    const drop = dropOf(
      {
        id: element.dataset.dragList!,
        items: items.map((one) => one.dataset.dragItem!),
        more: element.dataset.dragMore !== undefined,
      },
      item,
      dropIndex(
        rects.map((rect) => rect.top + rect.height / 2),
        y,
      ),
    );
    if (!drop) return null;
    const top =
      rects[drop.index]?.top ??
      others[drop.index - 1]?.getBoundingClientRect().bottom ??
      box.top;
    return { drop, mark: { left: box.left, top, width: box.width } };
  }
  return null;
}

/** What scrolls up and down around the area; null for the window. */
export function scrollerOf(area: HTMLElement): HTMLElement | null {
  for (let one = area.parentElement; one; one = one.parentElement) {
    if (
      one !== document.body &&
      one !== document.documentElement &&
      one.scrollHeight > one.clientHeight &&
      /auto|scroll/.test(getComputedStyle(one).overflowY)
    ) {
      return one;
    }
  }
  return null;
}

/**
 * A drag with mouse, pen or finger. `start` begins it when something is pressed: `locate` says for a point of the
 * window where a drop would land, `element` is shown as the one that is on its way.
 */
export function useDrag<T>(
  area: RefObject<HTMLElement | null>,
  onDrop: (drop: T) => void,
) {
  const stop = useRef<() => void>(undefined);
  const latest = useRef(onDrop);
  const [mark, setMark] = useState<Mark | null>(null);
  useEffect(() => {
    latest.current = onDrop;
  });
  useEffect(() => () => stop.current?.(), []);

  function start(
    event: ReactPointerEvent,
    locate: (x: number, y: number) => Found<T> | null,
    element?: HTMLElement,
  ) {
    if (event.button !== 0) return;
    // Keeps the mouse from selecting text on the way.
    event.preventDefault();
    stop.current?.();
    const from = { x: event.clientX, y: event.clientY };
    let at = from;
    let dragging = false;
    let frame = 0;
    let found: Found<T> | null = null;
    const scroller = scrollerOf(area.current!);

    const update = () => {
      found = locate(at.x, at.y);
      setMark(found?.mark ?? null);
    };
    const scroll = () => {
      const edges = scroller?.getBoundingClientRect() ?? {
        top: 0,
        bottom: window.innerHeight,
      };
      const by =
        at.y < edges.top + EDGE ? -12 : at.y > edges.bottom - EDGE ? 12 : 0;
      const { left, right } = area.current!.getBoundingClientRect();
      const aside =
        at.x < left + EDGE && at.x < from.x - SIDEWAYS
          ? -8
          : at.x > right - EDGE && at.x > from.x + SIDEWAYS
            ? 8
            : 0;
      if (by !== 0) (scroller ?? window).scrollBy(0, by);
      if (aside !== 0) area.current!.scrollBy(aside, 0);
      if (by !== 0 || aside !== 0) update();
      frame = requestAnimationFrame(scroll);
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      at = { x: next.clientX, y: next.clientY };
      if (!dragging) {
        if (Math.hypot(at.x - from.x, at.y - from.y) < THRESHOLD) return;
        dragging = true;
        if (element) element.style.opacity = "0.5";
        // Snapping would undo every small step.
        area.current!.style.scrollSnapType = "none";
        frame = requestAnimationFrame(scroll);
      }
      update();
    };
    const end = () => {
      cancelAnimationFrame(frame);
      if (element) element.style.opacity = "";
      area.current?.style.removeProperty("scroll-snap-type");
      setMark(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      stop.current = undefined;
    };
    const up = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      end();
      if (dragging && found) latest.current(found.drop);
    };
    const cancel = (next: PointerEvent) => {
      if (next.pointerId === event.pointerId) end();
    };
    const key = (next: KeyboardEvent) => {
      if (next.key === "Escape") end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    stop.current = end;
  }
  return { mark, start };
}

/** Shows where a drop would land. */
export function DropMark({ mark }: { mark: Mark | null }) {
  if (!mark) return null;
  return (
    <div
      aria-hidden="true"
      data-drag-line
      className={`pointer-events-none fixed z-20 ${
        mark.height === undefined
          ? "bg-accent h-1 -translate-y-1/2 rounded-full"
          : "border-accent rounded-box border-4"
      }`}
      style={mark}
    />
  );
}

/** The area scrolls sideways itself when its lists stand side by side. */
export function DragArea({
  onDrop,
  children,
  className,
}: {
  onDrop: (drop: Drop) => void;
  children: ReactNode;
  className?: string;
}) {
  const area = useRef<HTMLDivElement>(null);
  const { mark, start } = useDrag<Drop>(area, ({ item, list, after, into }) =>
    onDrop({ item, list, after, ...(into && { into }) }),
  );

  function press(event: ReactPointerEvent) {
    const element = (event.target as Element)
      .closest("[data-drag-handle]")
      ?.closest<HTMLElement>("[data-drag-item]");
    if (!element) return;
    const item = element.dataset.dragItem!;
    start(event, (x, y) => locate(area.current!, item, x, y), element);
  }

  return (
    <div ref={area} onPointerDown={press} className={className}>
      {children}
      <DropMark mark={mark} />
    </div>
  );
}

/**
 * Where an entry is picked up. Only here a finger drags instead of scrolling. Hidden from keyboard
 * and screen reader, which cannot use it.
 */
export function DragHandle({
  className = "min-w-target",
}: {
  /** Width and visibility. */
  className?: string;
}) {
  return (
    <span
      data-drag-handle
      aria-hidden="true"
      className={`${className} min-h-target text-muted flex shrink-0 cursor-grab touch-none items-center justify-center select-none`}
    >
      <Icon name="drag" />
    </span>
  );
}
