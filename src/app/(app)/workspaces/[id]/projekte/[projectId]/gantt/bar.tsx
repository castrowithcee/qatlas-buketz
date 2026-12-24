import Link from "next/link";
import type { CSSProperties } from "react";
import { Icon } from "@/app/_ui/icons";
import type { StatusMark } from "@/app/_ui/status";
import type { GanttRow } from "./data";
import type { Fitted } from "./scale";

const TONE: Record<StatusMark, string> = {
  open: "[--tone:var(--control)]",
  active: "[--tone:var(--accent)]",
  review: "[--tone:var(--notice)]",
  done: "[--tone:var(--positive)]",
  discarded: "border-dashed [--tone:var(--control)]",
};
const LATE = "[--tone:var(--negative)]";

const days = (count: number) => `calc(var(--day) * ${count})`;

/**
 * The bar of a task, a link that opens it. It takes the whole height of its row, so that a finger
 * meets it; what is seen of it is the span inside.
 */
export function Bar({
  entry,
  bar,
  task,
  mark,
  isLate,
  href,
  facts,
  date,
}: Pick<GanttRow, "task"> & {
  /** See entryOf. */
  entry: string;
  bar: Fitted;
  mark: StatusMark;
  isLate: boolean;
  href: string;
  /** All the bar shows, in words. */
  facts: string;
  /** Its last day. */
  date: string;
}) {
  const { at, length, isCutBefore, isCutAfter } = bar;
  const tone = isLate ? LATE : TONE[mark];
  // Behind the edge there is no room for the date.
  const beside: CSSProperties = isCutAfter
    ? { right: `calc(100% - ${days(at)} + 0.5rem)` }
    : task.milestone
      ? { left: `calc(${days(at + 0.5)} + 1rem)` }
      : { left: `calc(${days(at + length)} + 0.875rem)` };
  return (
    <>
      <Link
        href={href}
        prefetch={false}
        draggable={false}
        data-gantt-bar={entry}
        title={`${task.title}\n${facts}`}
        style={
          task.milestone
            ? { left: days(at + 0.5) }
            : { left: days(at), width: days(length) }
        }
        // The names cover what scrolls below them.
        className={`group/bar absolute inset-y-0 z-2 flex scroll-ml-(--name) items-center outline-none ${task.milestone ? "w-6 -translate-x-1/2 justify-center" : ""}`}
      >
        <span
          className={`group-focus-visible/bar:outline-accent shrink-0 border border-(--tone) group-focus-visible/bar:outline-2 group-focus-visible/bar:outline-offset-2 ${tone} ${
            task.milestone
              ? `size-[0.8125rem] rotate-45 rounded-[0.125rem] ${isLate ? "bg-(--tone)" : "bg-fg border-fg"}`
              : `h-[1.375rem] bg-[color-mix(in_oklab,var(--tone)_30%,var(--bg))] ${isCutBefore ? "rounded-l-none border-l-0" : "rounded-l-[0.375rem]"} ${isCutAfter ? "rounded-r-none border-r-0" : "rounded-r-[0.375rem]"}`
          }`}
          style={task.milestone ? undefined : { width: days(length) }}
        />
        <span className="sr-only">
          {task.title}, {facts}
        </span>
      </Link>
      <span
        aria-hidden="true"
        style={beside}
        className={`bg-bg pointer-events-none absolute top-1/2 z-1 flex -translate-y-1/2 items-center gap-1 rounded-[0.1875rem] px-0.5 text-xs whitespace-nowrap ${isLate ? "text-negative" : "text-muted"}`}
      >
        {isLate && <Icon name="clock" className="size-3" />}
        {date}
        {isCutAfter && <Icon name="forward" className="size-3" />}
      </span>
    </>
  );
}
