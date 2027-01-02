"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type TouchEvent,
} from "react";
import { MenuPopover, type MenuItem } from "@/app/_ui/menu";
import { tellKnown } from "@/app/_ui/page-loading/known-task";
import { StatusSign, type StatusMark } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import type { Color } from "@/lib/catalogs/rules";
import { isHere } from "../aufgaben/detail/use-task-way";
import { useAddTask } from "./add-task";
import { dayTasksAction } from "./day-actions";
import { longDay } from "./address";
import { useOtherCount } from "./other-dates";

/** A task as the menu of a day names it. */
export type NamedTask = {
  id: string;
  title: string;
  mark: StatusMark;
  color?: Color;
  projectId: string;
};
/** The tasks of a day as far as they are read, and how many there are. */
export type NamedDay = { tasks: NamedTask[]; count: number };

const Context = createContext<{
  /** The one day the tab key reaches. */
  current: string;
  setCurrent: (day: string) => void;
  open: (day: string) => void;
} | null>(null);

const DAY = "[data-day-button]";
const isSeen = (element: Element) => element.getClientRects().length > 0;
/** The button of the day, or on a phone its link. */
const buttonOf = (root: HTMLElement, day: string) => {
  const both = [
    ...root.querySelectorAll<HTMLElement>(`[data-day-button="${day}"]`),
  ];
  return both.find(isSeen) ?? both[0];
};

/** Travel of a finger that turns the page, and how much of it may lead up or down. */
const SWIPE = 56;
const SLOPE = 0.5;
/** As in drag.tsx: a finger that travels less for so long means to hold, not to swipe. */
const WOBBLE = 10;
const HOLD_MS = 400;

/**
 * Around the days of the month: arrow keys go from day to day, a finger turns the page by swiping,
 * and one menu shows all tasks of a day.
 */
export function MonthDays({
  workspaceId,
  projectId,
  query,
  chosen,
  days,
  previous,
  next,
  className,
  children,
}: {
  workspaceId: string;
  /** Null: the own tasks over several projects. */
  projectId: string | null;
  /** The display options as the address writes them. */
  query: string;
  /** The day the tab key reaches first. */
  chosen: string;
  days: Record<string, NamedDay>;
  /** Addresses of the months before and after. */
  previous: string;
  next: string;
  className: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const add = useAddTask();
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [focused, setCurrent] = useState(chosen);
  const [opened, setOpened] = useState<{
    day: string;
    /** What was read beyond that of the page. */
    read?: NamedDay;
    state: "ready" | "reading" | "failed";
  }>({ day: chosen, state: "ready" });
  const touch = useRef<{
    x: number;
    y: number;
    at: number;
    isMoving: boolean;
  } | null>(null);

  const { day, read, state } = opened;
  const known = read ?? days[day] ?? { tasks: [], count: 0 };

  /** Reads further tasks of the day besides the first ones. */
  async function load(day: string, first: number) {
    setOpened((now) => ({ ...now, day, state: "reading" }));
    const found = await dayTasksAction(
      { workspaceId, projectId },
      query,
      day,
      first,
    ).catch(() => null);
    // Another day may be open by now.
    setOpened((now) =>
      now.day !== day
        ? now
        : found
          ? { day, read: found, state: "ready" }
          : { ...now, state: "failed" },
    );
  }

  function open(day: string) {
    setCurrent(day);
    setOpened({ day, state: "ready" });
    menu.current!.showPopover();
    const { tasks, count } = days[day]!;
    if (count > tasks.length) void load(day, 0);
  }

  function onKeyDown(event: KeyboardEvent) {
    const from = (event.target as Element).closest<HTMLElement>(DAY);
    const step = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    }[event.key];
    if (!from || !step) return;
    event.preventDefault();
    const all = Object.keys(days);
    const to = all[all.indexOf(from.dataset.dayButton!) + step];
    if (to) buttonOf(root.current!, to)?.focus();
  }

  function onTouchStart({ touches, timeStamp: at }: TouchEvent) {
    const { clientX: x, clientY: y } = touches[0]!;
    touch.current = touches.length === 1 ? { x, y, at, isMoving: false } : null;
  }
  function onTouchMove({ touches, timeStamp }: TouchEvent) {
    const start = touch.current;
    if (!start || start.isMoving) return;
    const { clientX, clientY } = touches[0]!;
    if (Math.hypot(clientX - start.x, clientY - start.y) < WOBBLE) return;
    if (timeStamp - start.at < HOLD_MS) start.isMoving = true;
    else touch.current = null;
  }
  function onTouchEnd({ changedTouches }: TouchEvent) {
    const start = touch.current;
    touch.current = null;
    if (!start?.isMoving) return;
    const { clientX, clientY } = changedTouches[0]!;
    const across = clientX - start.x;
    if (
      Math.abs(across) >= SWIPE &&
      Math.abs(clientY - start.y) <= Math.abs(across) * SLOPE
    ) {
      router.replace(across < 0 ? next : previous, { scroll: false });
    }
  }

  const items: MenuItem[] = [
    ...known.tasks.map(({ id, title, mark, color }) => ({
      id: `task:${id}`,
      label: (
        <span className="flex min-w-0 items-center gap-2">
          <StatusSign mark={mark} color={color} />
          <span className="min-w-0 break-words">{title}</span>
        </span>
      ),
      text: title,
      group: longDay(day),
    })),
    ...(known.count === 0
      ? [
          {
            id: "none",
            label: "Nichts fällig.",
            disabled: true,
            group: longDay(day),
          },
        ]
      : []),
    ...(known.count > known.tasks.length
      ? [
          {
            id: "more",
            label:
              state === "reading"
                ? "Wird geladen …"
                : state === "failed"
                  ? "Laden fehlgeschlagen. Erneut versuchen"
                  : `${known.count - known.tasks.length} weitere laden`,
            keep: true,
          },
        ]
      : []),
    ...(add
      ? [
          {
            id: "add",
            label: "Aufgabe anlegen",
            icon: "plus" as const,
            separated: true,
          },
        ]
      : []),
  ];

  return (
    <Context
      value={{
        // Of another month by now.
        current: focused in days ? focused : chosen,
        setCurrent,
        open,
      }}
    >
      <div
        ref={root}
        onKeyDown={onKeyDown}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => (touch.current = null)}
        // There it leads to the month before.
        data-no-edge-back
        className={`[touch-action:pan-y_pinch-zoom] ${className}`}
      >
        {children}
      </div>
      <MenuPopover
        ref={menu}
        label={`Aufgaben am ${longDay(day)}`}
        items={items}
        anchor={() => {
          const button = buttonOf(root.current!, day);
          return (button ?? root.current!).getBoundingClientRect();
        }}
        onClose={() => buttonOf(root.current!, day)?.focus()}
        onSelect={({ id }) => {
          if (id === "add") return add!(day);
          if (id === "more") {
            return state === "reading"
              ? undefined
              : void load(day, known.tasks.length);
          }
          const task = known.tasks.find((one) => `task:${one.id}` === id)!;
          const address = taskPath(workspaceId, task.projectId, task.id);
          if (isHere(address)) return;
          tellKnown(address, { title: task.title });
          router.push(address);
        }}
      />
    </Context>
  );
}

function useDay() {
  const value = useContext(Context);
  if (!value) throw new Error("outside of MonthDays");
  return value;
}

/** What names the day: on a phone a link that lists it below the month, else the button of its menu. */
export function DayButton({
  day,
  label,
  isToday,
  isChosen,
  isOutside,
  href,
  children,
}: {
  day: string;
  /** Names the day with the number of its tasks. */
  label: string;
  isToday: boolean;
  /** Its tasks are listed on a phone. */
  isChosen: boolean;
  /** In the month before or after. */
  isOutside: boolean;
  href: string;
  /** The signs of its tasks, for a phone. */
  children: ReactNode;
}) {
  const { current, setCurrent, open } = useDay();
  const others = useOtherCount(day);
  const shared = {
    "data-day-button": day,
    tabIndex: day === current ? 0 : -1,
    onFocus: () => setCurrent(day),
    "aria-label": others
      ? `${label}, ${others === 1 ? "1 Termin" : `${others} Termine`} aus anderen Kalendern`
      : label,
  };
  const number = Number(day.slice(-2));
  const tone = isToday
    ? "bg-accent text-accent-fg font-semibold"
    : isOutside
      ? "text-faint"
      : "";
  return (
    <>
      <Link
        {...shared}
        href={href}
        replace
        scroll={false}
        prefetch={false}
        aria-current={isChosen ? "date" : undefined}
        className="flex min-h-[2.875rem] w-full min-w-0 flex-col items-center focus-visible:-outline-offset-2 md:hidden"
      >
        <span
          className={`flex aspect-square w-[min(2.25rem,100%)] items-center justify-center rounded-full text-[0.8125rem] tabular-nums ${tone} ${isChosen ? "ring-accent ring-2 ring-inset" : ""}`}
        >
          {number}
        </span>
        <span className="flex h-1.5 gap-[3px]">{children}</span>
      </Link>
      <button
        {...shared}
        type="button"
        aria-haspopup="menu"
        onClick={() => open(day)}
        className={`rounded-control pointer-coarse:min-h-target pointer-coarse:min-w-target flex h-6 min-h-0 min-w-6 items-center justify-center px-1 text-[0.8125rem] tabular-nums max-md:hidden ${tone} ${isToday ? "" : "hover:bg-hover"}`}
      >
        {number}
      </button>
    </>
  );
}

/** Opens the menu of the day, which shows what the day has no room for. */
export function MoreOfDay({
  day,
  count,
  label,
}: {
  day: string;
  count: number;
  label: string;
}) {
  const { open } = useDay();
  return (
    <button
      type="button"
      aria-haspopup="menu"
      aria-label={label}
      onClick={() => open(day)}
      className="text-muted hover:bg-hover rounded-control pointer-coarse:min-h-target min-h-5 min-w-0 self-start px-1.5 text-xs"
    >
      {count} weitere
    </button>
  );
}
