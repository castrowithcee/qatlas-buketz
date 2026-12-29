"use client";

import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/app/_ui/icons";
import { statusInk, type StatusMark } from "@/app/_ui/status";
import type { Color } from "@/lib/catalogs/rules";
import { barOf } from "@/lib/tasks/schedule";
import { useMovedDates, useSchedule } from "../aufgaben/schedule-context";
import { shortDate } from "../aufgaben/values";
import { fit, type Fitted, type Range } from "./scale";

const TONE: Record<StatusMark, string> = {
  open: "[--tone:var(--control)]",
  active: "[--tone:var(--accent)]",
  review: "[--tone:var(--notice)]",
  done: "[--tone:var(--positive)]",
  discarded: "border-dashed [--tone:var(--control)]",
};
const LATE = "[--tone:var(--negative)]";

/** Its ends reach a little beyond it, so that a short bar can still be taken in the middle. */
const END =
  "absolute inset-y-0 w-[calc(0.25rem+min(0.375rem,25%))] cursor-ew-resize pointer-coarse:hidden";

const days = (count: number) => `calc(var(--day) * ${count})`;

/**
 * The bar of a task, a link that opens it. It takes the whole height of its row, so that a finger
 * meets it; what is seen of it is the span inside. `data-gantt-part` is what BarDrag moves alone.
 */
export function Bar({
  entry,
  bar: own,
  range,
  id,
  title,
  isMilestone = false,
  mark,
  color,
  statusColor,
  share,
  isLate,
  href,
  facts,
  date,
  children,
}: {
  /** See entryOf. */
  entry: string;
  bar: Fitted;
  range: Range;
  id: string;
  title: string;
  isMilestone?: boolean;
  /** Tells the color where `color` is none. */
  mark: StatusMark;
  /** Any CSS color. */
  color?: string;
  /** Of the status; tells the color where `color` is none. */
  statusColor?: Color;
  /** How much of it is done, from 0 to 1. */
  share?: number;
  isLate: boolean;
  href: string;
  /** All the bar shows, in words. */
  facts: string;
  /** Its last day. */
  date: string;
  /** Behind the date. */
  children?: ReactNode;
}) {
  const { tasks, options, link } = useSchedule()!;
  const canEdit = tasks[id]!.canEdit;
  const moved = useMovedDates(id);
  const movedBar =
    moved && barOf({ ...moved, milestone: isMilestone }, options.timeZone);
  const { at, length, isCutBefore, isCutAfter } = movedBar
    ? fit(movedBar, range)
    : own;
  const tone = color ? "" : isLate ? LATE : TONE[mark];
  // Behind the edge there is no room for the date.
  const beside: CSSProperties = isCutAfter
    ? { right: `calc(100% - ${days(at)} + 0.5rem)` }
    : isMilestone
      ? { left: `calc(${days(at + 0.5)} + 1rem)` }
      : { left: `calc(${days(at + length)} + 0.875rem)` };
  return (
    <>
      <Link
        href={href}
        prefetch={false}
        draggable={false}
        data-gantt-bar={entry}
        aria-keyshortcuts={
          canEdit
            ? `ArrowLeft ArrowRight${isMilestone ? "" : " Shift+ArrowLeft Shift+ArrowRight"}`
            : undefined
        }
        data-tip={`${title}\n${facts}`}
        style={
          isMilestone
            ? { left: days(at + 0.5) }
            : { left: days(at), width: days(length) }
        }
        // The names cover what scrolls below them.
        className={`group/bar absolute inset-y-0 z-2 flex scroll-ml-(--name) items-center outline-none ${isMilestone ? "w-6 -translate-x-1/2 justify-center" : ""} ${canEdit ? "cursor-grab select-none [-webkit-touch-callout:none] active:cursor-grabbing" : ""}`}
      >
        <span
          className={`group-focus-visible/bar:outline-accent shrink-0 border border-(--tone) group-focus-visible/bar:outline-2 group-focus-visible/bar:outline-offset-2 ${tone} ${
            isMilestone
              ? `size-[0.8125rem] rotate-45 rounded-[0.125rem] ${isLate ? "bg-(--tone)" : "bg-fg border-fg"}`
              : `h-[1.375rem] bg-[color-mix(in_oklab,var(--tone)_30%,var(--bg))] ${isCutBefore ? "rounded-l-none border-l-0" : "rounded-l-[0.375rem]"} ${isCutAfter ? "rounded-r-none border-r-0" : "rounded-r-[0.375rem]"}`
          }`}
          style={
            isMilestone
              ? undefined
              : ({
                  width: days(length),
                  ...(statusColor &&
                    !isLate && { "--tone": statusInk(statusColor) }),
                  ...(color && { "--tone": color }),
                } as CSSProperties)
          }
        >
          {share !== undefined && share > 0 && (
            <span
              data-gantt-share
              className="block h-full bg-[color-mix(in_oklab,var(--tone)_65%,var(--bg))]"
              style={{ width: `${share * 100}%` }}
            />
          )}
        </span>
        <span className="sr-only">
          {title}, {facts}
        </span>
        {canEdit && !isMilestone && (
          <>
            {!isCutBefore && (
              <span data-gantt-part="start" className={`${END} -left-1`} />
            )}
            {!isCutAfter && (
              <>
                <span data-gantt-part="end" className={`${END} -right-1`} />
                {link && (
                  <span
                    data-gantt-part="link"
                    className="absolute top-1/2 left-full flex size-3.5 -translate-y-1/2 cursor-crosshair items-center justify-end opacity-0 group-hover/bar:opacity-100 group-focus-visible/bar:opacity-100 pointer-coarse:hidden"
                  >
                    <span className="border-accent bg-bg size-3 rounded-full border-2" />
                  </span>
                )}
              </>
            )}
          </>
        )}
      </Link>
      <span
        aria-hidden="true"
        style={beside}
        className={`bg-bg pointer-events-none absolute top-1/2 z-1 flex -translate-y-1/2 items-center gap-1 rounded-[0.1875rem] px-0.5 text-xs whitespace-nowrap ${isLate ? "text-negative" : "text-muted"}`}
      >
        {isLate && <Icon name="clock" className="size-3" />}
        {moved?.deadline
          ? shortDate(moved.deadline, new Date(), options.timeZone)
          : date}
        {isCutAfter && <Icon name="forward" className="size-3" />}
        {children}
      </span>
    </>
  );
}
