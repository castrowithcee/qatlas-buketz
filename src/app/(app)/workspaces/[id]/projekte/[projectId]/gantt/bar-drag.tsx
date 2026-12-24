"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { DropMark, useDrag } from "@/app/_ui/drag";
import type { ScheduleDates } from "@/lib/tasks/schedule";
import { taskIdOf } from "../aufgaben/place";
import { useSchedule, type Seen } from "../aufgaben/schedule-context";
import { movedDates, stepOf, type Part } from "./move";
import { barText } from "./bar-text";

/** Keys that follow each other this closely are one change. */
const PAUSE_MS = 600;
const TURNED =
  "Diese Aufgabe beginnt nach ihrer Deadline oder läge außerhalb des Kalenders. Ändere ihre Termine im Menü unter „Termin ändern“.";

type Point = { x: number; y: number };
type Box = { left: number; top: number; width: number; height: number };
type Dragged =
  | {
      kind: "move";
      seen: Seen;
      dates: ScheduleDates | null;
      bar: HTMLElement;
      /** Above the bar at the pointer, in the window. */
      at: Point;
    }
  /** to: the task below the pointer that may wait for the other one. */
  | { kind: "link"; id: string; from: Point; at: Point; to: Target | null };
type Target = { id: string; title: string; box: Box };

/** That something is dragged is all that is needed of the mark. */
const ANYWHERE = { left: 0, top: 0, width: 0 };

const barOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest<HTMLElement>("[data-gantt-bar]")
    : null;
const idOf = (bar: HTMLElement) => taskIdOf(bar.dataset.ganttBar!);

/**
 * Around the rows of a Gantt chart: moves the bars of the tasks the account may edit, with mouse,
 * finger and arrow keys, and connects them from the dot at their end. Only the bar in question renders
 * again meanwhile.
 */
export function BarDrag({
  box,
  names,
  dayAtX,
  children,
}: {
  /** What scrolls. */
  box: RefObject<HTMLElement | null>;
  /** What stands before the days. */
  names: RefObject<HTMLElement | null>;
  /** The day at a point of the window, counted from anywhere. */
  dayAtX: (x: number) => number;
  children: ReactNode;
}) {
  const schedule = useSchedule()!;
  const { tasks, options, moves } = schedule;
  const root = useRef<HTMLDivElement>(null);
  const upright = useRef(false);
  const previewed = useRef<string | null>(null);
  const typed = useRef<{
    seen: Seen;
    dates: ScheduleDates;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  /** The bar whose task was changed: the page may take the focus from it. */
  const used = useRef<string | null>(null);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [spoken, setSpoken] = useState("");

  const { mark, start, heldRef } = useDrag<Dragged>(box, drop, false, {
    covered: () => names.current!.offsetWidth,
    isUpright: () => upright.current,
  });

  function drop(dropped: Dragged) {
    if (dropped.kind === "link") {
      const { id, to } = dropped;
      if (!to) return;
      if (tasks[to.id]?.waitsFor.includes(id)) {
        return schedule.refuse(
          `„${to.title}“ wartet schon auf „${tasks[id]?.title}“.`,
        );
      }
      return schedule.link(to.id, id, true);
    }
    const { seen, dates, bar } = dropped;
    used.current = bar.dataset.ganttBar!;
    bar.focus({ preventScroll: true });
    if (dates) schedule.move(seen, dates);
    else schedule.refuse(TURNED);
  }

  // Dropped or put back: what was sent is shown by itself.
  useEffect(() => {
    if (mark || previewed.current === null) return;
    moves.preview(previewed.current, null);
    previewed.current = null;
  }, [mark, moves]);

  /** Sends what the keys changed. */
  function flush() {
    const held = typed.current;
    if (!held) return;
    typed.current = null;
    clearTimeout(held.timer);
    schedule.move(held.seen, held.dates);
    moves.preview(held.seen.task.id, null);
  }
  const onLeave = useEffectEvent(flush);
  useEffect(() => () => onLeave(), []);

  // The page shows other tasks: the bar may have gone to another place, and the focus with it.
  useEffect(() => {
    const entry = used.current;
    used.current = null;
    if (entry === null || document.activeElement !== document.body) return;
    root
      .current!.querySelector<HTMLElement>(
        `[data-gantt-bar="${CSS.escape(entry)}"]`,
      )
      ?.focus({ preventScroll: true });
  }, [tasks]);

  // Not from React, whose listeners are passive: a held finger would scroll, and click when lifted.
  useEffect(() => {
    const element = root.current!;
    const keep = (event: Event) => {
      const isHeld = heldRef.current && event.type !== "selectstart";
      const isNative =
        event.type === "dragstart" || event.type === "selectstart";
      if ((isHeld || (isNative && barOf(event.target))) && event.cancelable) {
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

  /** The task whose bar or name lies below the pointer, if it may wait for the dragged one. */
  function targetAt(x: number, y: number, id: string): Target | null {
    const shown = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-gantt-bar], [data-gantt-name]");
    if (!shown || !root.current!.contains(shown)) return null;
    const row = shown.closest<HTMLElement>("[data-gantt-row]")!;
    const task = tasks[taskIdOf(row.dataset.ganttRow!)];
    if (!task?.canEdit || task.id === id) return null;
    const { left, top, width, height } = shown.getBoundingClientRect();
    return {
      id: task.id,
      title: task.title,
      box: { left, top, width, height },
    };
  }

  function press(event: PointerEvent) {
    const isTouch = event.pointerType === "touch";
    // Another finger changes nothing.
    if (isTouch && !event.isPrimary) return;
    heldRef.current = false;
    used.current = null;
    const target = event.target as Element;
    const bar = barOf(target);
    if (!bar || !tasks[idOf(bar)]?.canEdit) return;
    flush();
    const id = idOf(bar);
    const pulled = target.closest<HTMLElement>("[data-gantt-part]");
    const part = (!isTouch && pulled?.dataset.ganttPart) || "all";
    upright.current = part === "link";

    if (part === "link") {
      const locate = (x: number, y: number) => {
        // Where the dot is by now: the chart scrolls along.
        const dot = pulled!.getBoundingClientRect();
        const drop: Dragged = {
          kind: "link",
          id,
          from: { x: dot.left + dot.width / 2, y: dot.top + dot.height / 2 },
          at: { x, y },
          to: targetAt(x, y, id),
        };
        setDragged(drop);
        return { drop, mark: ANYWHERE };
      };
      return start(event, locate, undefined, undefined, true);
    }

    const seen = schedule.look(id);
    const from = dayAtX(event.clientX);
    let days = 0;
    let dates = movedDates(seen.task, "all", 0, options);
    const locate = (x: number) => {
      const next = Math.round(dayAtX(x) - from);
      if (next !== days) {
        days = next;
        // Where it cannot lie, it stays where it was before.
        dates = movedDates(seen.task, part as Part, days, options) ?? dates;
        previewed.current = id;
        if (dates) moves.preview(id, dates);
      }
      const { top } = bar.getBoundingClientRect();
      const drop: Dragged = {
        kind: "move",
        seen,
        dates,
        bar,
        at: { x, y: top },
      };
      setDragged(drop);
      return { drop, mark: ANYWHERE };
    };
    start(
      event,
      locate,
      bar,
      isTouch
        ? () => {
            const menu = bar
              .closest("[data-gantt-row]")!
              .querySelector<HTMLElement>("[data-drag-menu] button");
            // After the event: the browser closes on it what is open.
            setTimeout(() => menu?.click());
          }
        : undefined,
      !isTouch,
    );
  }

  function onKeyDown(event: KeyboardEvent) {
    const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
    if ((key !== "ArrowLeft" && key !== "ArrowRight") || altKey || ctrlKey) {
      return;
    }
    const bar = barOf(event.target);
    if (metaKey || !bar || !tasks[idOf(bar)]?.canEdit) return;
    // Not from here: the chart would scroll.
    event.preventDefault();
    const id = idOf(bar);
    if (typed.current?.seen.task.id !== id) flush();
    const seen = typed.current?.seen ?? schedule.look(id);
    if (shiftKey && seen.task.milestone) {
      return setSpoken("Ein Meilenstein hat kein eigenes Ende.");
    }
    const now = { ...seen.task, ...typed.current?.dates };
    const part = shiftKey ? "end" : "all";
    const step = stepOf(now, part, key === "ArrowRight" ? 1 : -1, options);
    const dates = movedDates(now, part, step, options);
    if (!dates) return schedule.refuse(TURNED);
    clearTimeout(typed.current?.timer);
    typed.current = { seen, dates, timer: setTimeout(flush, PAUSE_MS) };
    used.current = bar.dataset.ganttBar!;
    moves.preview(id, dates);
    setSpoken(barText({ ...now, ...dates }, options.timeZone));
    requestAnimationFrame(() =>
      bar.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  }

  const link = mark && dragged?.kind === "link" ? dragged : null;
  const move = mark && dragged?.kind === "move" ? dragged : null;
  return (
    <div
      ref={root}
      onPointerDown={press}
      onKeyDown={onKeyDown}
      onBlur={(event: FocusEvent) => {
        if (barOf(event.target)) flush();
      }}
    >
      {children}
      <p role="status" className="sr-only">
        {spoken}
      </p>
      {move?.dates &&
        createPortal(
          <p
            aria-hidden="true"
            data-move-label
            className="bg-surface text-fg border-control rounded-control pointer-events-none fixed z-20 -mt-1 w-max -translate-x-1/2 -translate-y-full border px-2 py-1 text-sm shadow-lg"
            style={{
              left: `clamp(7rem, ${move.at.x}px, calc(100vw - 7rem))`,
              top: move.at.y,
            }}
          >
            {barText({ ...move.seen.task, ...move.dates }, options.timeZone)}
          </p>,
          document.body,
        )}
      {link &&
        // Out of the chart, which clips what leaves it.
        createPortal(
          <>
            <svg
              aria-hidden="true"
              data-link-line
              className="stroke-accent pointer-events-none fixed inset-0 z-20 size-full"
            >
              <line
                x1={link.from.x}
                y1={link.from.y}
                x2={link.at.x}
                y2={link.at.y}
                strokeWidth="2"
              />
            </svg>
            <DropMark
              mark={
                link.to && {
                  ...link.to.box,
                  label: `„${link.to.title}“ wartet dann auf „${tasks[link.id]?.title}“`,
                }
              }
            />
          </>,
          document.body,
        )}
    </div>
  );
}
