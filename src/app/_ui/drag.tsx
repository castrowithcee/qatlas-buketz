"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { coveredTop } from "./covered-top";
import { Icon } from "./icons";
import { takeTouch } from "./touch";

/**
 * Moving entries between lists with mouse, pen or finger. The markup says what takes part, so
 * server rendered rows work: a list is `data-drag-list="id"`, an entry in it `data-drag-item="id"`
 * and it is picked up at its `DragHandle`, or anywhere by a finger that is held on it. With
 * `data-drag-card` on it or on a part of it the mouse picks it up anywhere there, too, and a click on
 * it stays a click.
 * `data-drag-more` marks a list that continues beyond what is shown, `data-drag-whole` one whose
 * order is fixed, so that only the list is chosen. `data-drag-scroll` marks what scrolls up and down
 * around the entries of a list, which then goes along. It is never the only way: the page offers the
 * same moves without dragging, and `data-drag-menu` around the button of that menu lets a finger
 * open it by holding the entry without moving it.
 *
 * In a tree the lists lie inside their entries. The part of an entry without them is then marked
 * `data-drag-row`, and with `data-drag-nest` on the lists an entry can be dropped into another one.
 *
 * With `label` an area reaches beyond itself. Everything marked with `dropZone`, anywhere in the
 * window, is then offered to it, as are the lists in there. Of zones in each other it is the innermost
 * that `label` takes. `data-drag-unfold` marks the button that opens the row it is in: resting there
 * does so. Resting on a `data-drag-peek` asks for what it names to be shown while the drag lasts.
 */

let peeked: string | null = null;
const peekListeners = new Set<() => void>();

function peek(name: string | null) {
  if (peeked === name) return;
  peeked = name;
  for (const listener of peekListeners) listener();
}

/** The `data-drag-peek` that the drag on its way has rested on, null without one. */
export const useDragPeek = () =>
  useSyncExternalStore(
    (listener) => {
      peekListeners.add(listener);
      return () => void peekListeners.delete(listener);
    },
    () => peeked,
    () => null,
  );

/** Something outside of the area that may take the entry, such as a row of the sidebar. */
export type DropZone = { kind: string; id: string; name: string };

export const dropZone = ({ kind, id, name }: DropZone) => ({
  "data-drop-zone": id,
  "data-drop-kind": kind,
  "data-drop-name": name,
});

export type Drop = {
  item: string;
  list: string;
  /** The entry shown directly before it, null at the front and in a list taken as a whole. */
  after: string | null;
  /** Dropped into the entry named by list, to the end of what lies in it. */
  into?: true;
  /** Outside of the area. As a whole it is a drop into the list with its id. */
  zone?: DropZone;
  /** Where in the zone, as its Offer said. */
  place?: unknown;
};

/** Of the window. */
export type Point = { x: number; y: number };
/** What a zone with places of its own takes, and the mark that shows where. */
export type Offer = { label: string; mark: Mark; place: unknown };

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
export const THRESHOLD = 4;
/** Distance to the edge of the window or area at which it scrolls along. */
export const EDGE = 64;
/** Pointer travel towards a side before the area scrolls there: a handle may lie at its edge. */
const SIDEWAYS = 16;
/** How long a finger stays before it picks up. Shorter than what browsers take for their menu. */
const HOLD_MS = 400;
/** Travel of a finger that means to stay. */
const WOBBLE = 10;
/** How long a drag rests on something folded before it opens. */
const UNFOLD_MS = 700;

/** A line between two entries, or with a height the outline of a whole list. Without a width that is an upright line. */
export type Mark = {
  left: number;
  top: number;
  width: number;
  height?: number;
  /** What a drop here does. */
  label?: string;
};
export type Found<T> = { drop: T; mark: Mark };

export const rowOf = (item: Element) =>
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
      // A list may reach around the heading above its entries.
      element.querySelector("ul")?.getBoundingClientRect().top ??
      box.top;
    return { drop, mark: { left: box.left, top, width: box.width } };
  }
  return null;
}

/** The same for a point that shows something outside of the area, in one zone around it. */
function locateOutside(
  element: HTMLElement,
  shown: Element,
  item: string,
  x: number,
  y: number,
): Found<Drop> | null {
  const { dropZone: id, dropKind: kind, dropName: name } = element.dataset;
  const zone = { kind: kind!, id: id!, name: name! };
  if (element.contains(shown.closest("[data-drag-list]"))) {
    const found = locate(element, item, x, y);
    return found && { ...found, drop: { ...found.drop, zone } };
  }
  const { left, top, width, height } = rowOf(element);
  return {
    drop: { item, list: zone.id, after: null, into: true, zone },
    mark: { left, top, width, height },
  };
}

/** What scrolls up and down around something in it; null for the window. */
export function scrollerOf(inside: Element | null): Element | null {
  for (let one = inside; one; one = one.parentElement) {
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

/** The release of a dragged card must not click the link in it, also after Escape. */
export function swallowClick() {
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const released = () => {
    window.removeEventListener("pointerup", released);
    window.removeEventListener("pointercancel", released);
    // The click follows the release at once.
    setTimeout(() => window.removeEventListener("click", swallow, true));
  };
  window.addEventListener("click", swallow, true);
  window.addEventListener("pointerup", released);
  window.addEventListener("pointercancel", released);
}

/** For an area that scrolls both ways itself. */
type Inside = {
  /** How much of its left edge something covers, in pixels. */
  covered: () => number;
  /** Whether the drag that is on its way leads up and down as well. */
  isUpright: () => boolean;
};

/**
 * A drag with mouse, pen or finger. `start` begins it when something is pressed: `locate` says for a point of the
 * window where a drop would land, `element` is shown as the one that is on its way. With `onHeld` it begins once the
 * press was held, and that is called when it ends without travel. `reaches`: what is folded opens, and what lies
 * outside of the area scrolls along, too.
 */
export function useDrag<T>(
  area: RefObject<HTMLElement | null>,
  onDrop: (drop: T) => void,
  reaches = false,
  inside?: Inside,
) {
  const stop = useRef<() => void>(undefined);
  /** The touch has picked something up, until the next press. */
  const heldRef = useRef(false);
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
    onHeld?: () => void,
    /** Pressed on a card itself, where the press may still be a click. */
    onCard = false,
  ) {
    if (event.button !== 0) return;
    // Keeps the mouse from selecting text on the way. A tap must still click.
    if (!onHeld && !onCard) event.preventDefault();
    stop.current?.();
    let from = { x: event.clientX, y: event.clientY };
    let at = from;
    let dragging = false;
    let frame = 0;
    let found: Found<T> | null = null;
    let resting: { on: Element; since: number } | null = null;
    const own = inside ? area.current : scrollerOf(area.current!.parentElement);
    const hold =
      onHeld &&
      setTimeout(() => {
        // The finger swipes the row or the page.
        if (!takeTouch()) return end();
        heldRef.current = true;
        from = at;
        if (element) element.style.opacity = "0.5";
      }, HOLD_MS);

    const update = () => {
      found = locate(at.x, at.y);
      setMark(found?.mark ?? null);
    };
    const unfold = (shown: Element | null, now: number) => {
      const tab = shown?.closest<HTMLElement>("[data-drag-peek]");
      const row = shown?.closest("[data-drag-row]");
      const fold =
        tab ??
        (!row || element?.contains(row)
          ? null
          : row.querySelector<HTMLElement>(
              "[data-drag-unfold][aria-expanded=false]",
            ));
      if (!fold) resting = null;
      else if (resting?.on !== fold) resting = { on: fold, since: now };
      else if (now - resting.since >= UNFOLD_MS) {
        resting = null;
        if (tab) peek(tab.dataset.dragPeek!);
        else fold.click();
      }
    };
    const scroll = (now: number) => {
      const shown = inside ? null : document.elementFromPoint(at.x, at.y);
      const isBeside =
        reaches && shown !== null && !area.current!.contains(shown);
      const list = shown?.closest("[data-drag-scroll]");
      const scroller = isBeside
        ? scrollerOf(shown)
        : list && list.scrollHeight > list.clientHeight
          ? list
          : own;
      if (reaches) unfold(shown, now);
      const edges = scroller?.getBoundingClientRect() ?? {
        top: coveredTop(),
        bottom: window.innerHeight,
      };
      const by =
        inside && !inside.isUpright()
          ? 0
          : at.y < edges.top + EDGE
            ? -12
            : at.y > edges.bottom - EDGE
              ? 12
              : 0;
      const { left: outer, right } = area.current!.getBoundingClientRect();
      const left = outer + (inside?.covered() ?? 0);
      const aside = isBeside
        ? 0
        : at.x < left + EDGE && at.x < from.x - SIDEWAYS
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
        const travel = Math.hypot(at.x - from.x, at.y - from.y);
        if (onHeld && !heldRef.current) {
          // The finger scrolls.
          if (travel >= WOBBLE) end();
          return;
        }
        if (travel < (onHeld ? WOBBLE : THRESHOLD)) return;
        dragging = true;
        if (onCard) swallowClick();
        if (element) element.style.opacity = "0.5";
        // Snapping would undo every small step.
        if (getComputedStyle(area.current!).scrollSnapType !== "none") {
          area.current!.style.scrollSnapType = "none";
        }
        frame = requestAnimationFrame(scroll);
      }
      update();
    };
    const end = () => {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      if (element) element.style.opacity = "";
      area.current?.style.removeProperty("scroll-snap-type");
      setMark(null);
      peek(null);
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
      if (!dragging && heldRef.current) onHeld?.();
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
  return { mark, start, heldRef };
}

/** Shows where a drop would land. */
export function DropMark({ mark }: { mark: Mark | null }) {
  if (!mark) return null;
  const { label, ...box } = mark;
  const line = "bg-accent rounded-full";
  const isUpright = box.height !== undefined && box.width === 0;
  return (
    <div
      aria-hidden="true"
      data-drag-line
      className={`pointer-events-none fixed z-20 ${
        box.height === undefined
          ? `${line} h-1 -translate-y-1/2`
          : isUpright
            ? `${line} -translate-x-1/2`
            : "border-accent rounded-box border-4"
      }`}
      style={isUpright ? { ...box, width: 4 } : box}
    >
      {label && (
        // Above the pointer, which may be a finger, unless that is out of sight.
        <span
          data-drag-label
          className={`bg-surface text-fg border-control rounded-control absolute left-0 w-max border px-2 py-1 text-sm wrap-anywhere shadow-lg ${box.top < 64 ? "top-full mt-2" : "bottom-full mb-2"}`}
          style={{
            maxWidth: `min(18rem, calc(100vw - ${box.left}px - 1rem))`,
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}

/** What a finger does there by itself. */
const NO_HOLD = "input, textarea, select, [contenteditable], [popover], dialog";

/** The area scrolls sideways itself when its lists stand side by side. */
export function DragArea({
  onDrop,
  label,
  children,
  className = "",
}: {
  onDrop: (drop: Drop) => void;
  /**
   * What the drop does, shown at its target before. Null: it is not taken, and nothing is marked.
   * With an empty text there is only the mark. An Offer says itself where it lands.
   */
  label?: (drop: Drop, point: Point) => string | Offer | null;
  children: ReactNode;
  className?: string;
}) {
  const area = useRef<HTMLDivElement>(null);
  const { mark, start, heldRef } = useDrag<Drop>(
    area,
    ({ item, list, after, into, zone, place }) =>
      onDrop({
        item,
        list,
        after,
        ...(into && { into }),
        ...(zone && { zone }),
        ...(place !== undefined && { place }),
      }),
    label !== undefined,
  );

  // Without them a held finger scrolls, and clicks when it is lifted. Not from React, whose
  // listeners are passive, and not added during the touch, which Safari ignores.
  useEffect(() => {
    const element = area.current!;
    // A card dragged with the mouse must neither drag its link nor select text.
    const isOfCard = ({ type, target }: Event) => {
      if (type !== "dragstart" && type !== "selectstart") return false;
      const node = target as Node;
      const at = node instanceof Element ? node : node.parentElement;
      return !!at?.closest("[data-drag-card]") && !at.closest(NO_HOLD);
    };
    const keep = (event: Event) => {
      const isHeld = heldRef.current && event.type !== "selectstart";
      if ((isHeld || isOfCard(event)) && event.cancelable) {
        event.preventDefault();
      }
    };
    const kinds = [
      "touchmove",
      "touchend",
      "contextmenu",
      "dragstart",
      "selectstart",
    ];
    for (const kind of kinds) {
      element.addEventListener(kind, keep, { passive: false });
    }
    return () => {
      for (const kind of kinds) element.removeEventListener(kind, keep);
    };
  }, [heldRef]);

  function find(item: string, x: number, y: number): Found<Drop> | null {
    const labelled = (found: Found<Drop> | null): Found<Drop> | null => {
      const said = found && label ? label(found.drop, { x, y }) : null;
      if (said === null) return null;
      const { drop, mark } = found!;
      return typeof said === "string"
        ? { drop, mark: { ...mark, label: said } }
        : {
            drop: { ...drop, place: said.place },
            mark: { ...said.mark, label: said.label },
          };
    };
    const shown = label ? document.elementFromPoint(x, y) : null;
    if (!shown || area.current!.contains(shown)) {
      const found = locate(area.current!, item, x, y);
      return label ? labelled(found) : found;
    }
    const zoneAt = (at: Element | null | undefined) =>
      at?.closest<HTMLElement>("[data-drop-zone]");
    for (let zone = zoneAt(shown); zone; zone = zoneAt(zone.parentElement)) {
      const found = labelled(locateOutside(zone, shown, item, x, y));
      if (found) return found;
    }
    return null;
  }

  function press(event: ReactPointerEvent) {
    // Another finger changes nothing.
    if (event.pointerType === "touch" && !event.isPrimary) return;
    heldRef.current = false;
    const target = event.target as Element;
    const element = target.closest<HTMLElement>("[data-drag-item]");
    if (!element) return;
    const item = element.dataset.dragItem!;
    const locate = (x: number, y: number) => find(item, x, y);
    if (target.closest("[data-drag-handle]")) {
      return start(event, locate, element);
    }
    // The area may lie in a dialog itself.
    const isBusy = area.current!.contains(target.closest(NO_HOLD));
    if (isBusy) return;
    if (event.pointerType !== "touch") {
      const isCard = element.contains(target.closest("[data-drag-card]"));
      if (isCard && !target.closest("button, [data-drag-menu]")) {
        start(event, locate, element, undefined, true);
      }
      return;
    }
    start(event, locate, element, () => {
      const row = element.querySelector(":scope > [data-drag-row]") ?? element;
      const menu = row.querySelector<HTMLElement>("[data-drag-menu] button");
      // After the event: the browser closes on it what is open.
      setTimeout(() => menu?.click());
    });
  }

  return (
    <div
      ref={area}
      onPointerDown={press}
      className={`pointer-coarse:[&_[data-drag-item]]:select-none pointer-coarse:[&_[data-drag-item]]:[-webkit-touch-callout:none] ${className}`}
    >
      {children}
      <DropMark mark={mark} />
    </div>
  );
}

/**
 * Where an entry is picked up with the mouse. A finger holds the entry instead. Hidden from
 * keyboard and screen reader, which cannot use it.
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
      className={`${className} min-h-target text-muted flex shrink-0 cursor-grab touch-none items-center justify-center select-none pointer-coarse:hidden`}
    >
      <Icon name="drag" />
    </span>
  );
}
