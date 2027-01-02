"use client";

import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import { Segmented } from "@/app/_ui/choice";
import { GANTT_SCALE_COOKIE, remember } from "@/app/_ui/device-prefs";
import { Icon } from "@/app/_ui/icons";
import { TaskDragArea } from "../aufgaben/project-move";
import { useSchedule } from "../aufgaben/schedule-context";
import { BarDrag } from "./bar-drag";
import type { GanttLine } from "./data";
import { linePath } from "./lines";
import {
  DAY_WIDTHS,
  dayAt,
  dayLabels,
  labelled,
  monthLabels,
  scaleFor,
  xOf,
  type Range,
  type Scale,
  type Span,
} from "./scale";
import { usePinch } from "./use-pinch";

const SCALE_NAMES: { id: Scale; label: string }[] = [
  { id: "days", label: "Tage" },
  { id: "weeks", label: "Wochen" },
  { id: "months", label: "Monate" },
];
/** Everything in the chart is placed by --day, the width of one day. Not below that of SCALE. */
const DAY_WIDTH: Record<Scale, string> = {
  days: "[--day:1.75rem]",
  weeks: "[--day:1rem] max-md:[--day:0.5625rem]",
  months: "[--day:0.375rem]",
};
/** Where today stands when the chart opens, as part of what is seen. */
const TODAY_AT = 1 / 4;
/** From the middle of a milestone to its corner, in CSS pixels at the default text size. */
const CORNER = 10;

/** Begins on a Monday, as every chart does. */
const WEEKENDS =
  "repeating-linear-gradient(90deg, transparent 0 calc(var(--day) * 5), var(--raise) calc(var(--day) * 5) calc(var(--day) * 7))";

const nothing = () => {};

/** One CSS pixel at the default text size. */
const textUnit = () =>
  (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;

export type ChartBar = Span & { milestone: boolean };
type Measured = {
  /** Width of a day. */
  day: number;
  /** One CSS pixel at the default text size. */
  unit: number;
  /** By entry. */
  rows: Record<string, { middle: number; height: number }>;
};

const place = ({ at, length }: Span): CSSProperties => ({
  left: `calc(var(--day) * ${at})`,
  width: `calc(var(--day) * ${length})`,
});

/**
 * The time axis around the rows of a Gantt chart: what is above them, the lines between their bars
 * and the mark for today. Rows are marked `data-gantt-row` with their entry; their bars are placed
 * by --day alone, so another scale does not render them again.
 */
export function Chart({
  range,
  today,
  scale: stored,
  bars,
  lines,
  conflicts,
  weekends,
  canEdit,
  children,
}: {
  range: Range;
  today: number;
  /** As this device remembers it. */
  scale: Scale;
  /** By entry. */
  bars: Record<string, ChartBar>;
  lines: GanttLine[];
  conflicts: number;
  /** Whether Saturday and Sunday are marked. */
  weekends: boolean;
  canEdit: boolean;
  children: ReactNode;
}) {
  const { link } = useSchedule()!;
  const box = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  /** The day that stands so many pixels behind the names, whatever becomes of the scale. */
  const held = useRef<{ day: number; x: number } | null>(null);
  const lastWidth = useRef(0);
  const [scale, setScale] = useState(stored);
  /** The width of a day that two fingers chose, in rem. Null: that of the scale. */
  const [zoom, setZoom] = useState<number | null>(null);
  const pinched = useRef({ day: 0, width: 0 });
  const [part, setPart] = useState(() => labelled(range, today, today));
  const [measured, setMeasured] = useState<Measured | null>(null);

  const dayWidth = () =>
    track.current!.getBoundingClientRect().width / range.length;
  const seenWidth = () =>
    box.current!.clientWidth - corner.current!.offsetWidth;

  /** After scrolling. */
  function look() {
    const width = dayWidth();
    if (width === 0) return;
    const first = dayAt(range, box.current!.scrollLeft, width);
    const next = labelled(range, first, first + seenWidth() / width);
    setPart((now) =>
      now.at === next.at && now.length === next.length ? now : next,
    );
  }
  /** Scrolls so that the held day stands where it stood. */
  function settle() {
    const width = dayWidth();
    if (width === 0) return;
    lastWidth.current = width;
    held.current ??= { day: today, x: seenWidth() * TODAY_AT };
    const { day, x } = held.current;
    box.current!.scrollLeft = xOf(range, day, width) - x;
    look();
  }
  function toToday() {
    held.current = null;
    settle();
  }
  const dayBehind = (x: number) =>
    dayAt(range, box.current!.scrollLeft + x, dayWidth());
  function choose(next: Scale) {
    const x = seenWidth() / 2;
    held.current = { day: dayBehind(x), x };
    setZoom(null);
    setScale(next);
    remember(GANTT_SCALE_COOKIE, next);
  }

  const behindNames = (x: number) =>
    x - corner.current!.getBoundingClientRect().right;
  usePinch(box, {
    begin(at) {
      const x = behindNames(at);
      pinched.current = { day: dayBehind(x), width: dayWidth() };
    },
    move(by, at) {
      const { min, max } = DAY_WIDTHS;
      const { day, width } = pinched.current;
      const wanted = (width * by) / textUnit() / 16;
      const next = Math.min(max / 16, Math.max(min / 16, wanted));
      // Without React: at its end the state says the same.
      box.current!.style.setProperty("--day", `${next}rem`);
      held.current = { day, x: behindNames(at) };
      settle();
    },
    end() {
      const width = dayWidth() / textUnit();
      const next = scaleFor(width);
      setZoom(width / 16);
      setScale(next);
      remember(GANTT_SCALE_COOKIE, next);
    },
  });

  const onChart = useEffectEvent(settle);
  useLayoutEffect(() => onChart(), [scale, zoom, range.start, range.length]);

  const measure = useEffectEvent(() => {
    // The size of the text or the window has changed it.
    if (dayWidth() !== lastWidth.current) settle();
    const { top } = body.current!.getBoundingClientRect();
    const rows: Measured["rows"] = {};
    for (const row of body.current!.querySelectorAll<HTMLElement>(
      "[data-gantt-row]",
    )) {
      const { top: from, height } = row.getBoundingClientRect();
      rows[row.dataset.ganttRow!] = { middle: from - top + height / 2, height };
    }
    setMeasured({ day: dayWidth(), unit: textUnit(), rows });
  });
  // The rows are measured, because what is entered among them has any height.
  useEffect(() => {
    const observer = new ResizeObserver(() => measure());
    observer.observe(track.current!);
    return () => observer.disconnect();
  }, [lines]);

  return (
    <div className="@container -mx-4 flex min-w-0 flex-col md:-mx-6">
      <div className="flex flex-wrap items-center justify-end gap-2 px-4 pb-2 md:px-6">
        <div className="mr-auto flex flex-wrap items-center gap-2 text-[0.8125rem]">
          {conflicts > 0 && (
            <>
              <p className="text-negative flex items-center gap-1.5 font-[550]">
                <Icon name="warning" className="size-3.5" />
                {conflicts === 1 ? "1 Konflikt" : `${conflicts} Konflikte`}
              </p>
              <p className="text-muted">
                So oft beginnt eine Aufgabe, bevor eine andere endet, auf die
                sie wartet.
              </p>
            </>
          )}
          {canEdit && Object.keys(bars).length > 0 && (
            <p className="text-muted max-md:hidden pointer-coarse:hidden">
              {link
                ? "Balken ziehen verschiebt, der Punkt am Ende verbindet."
                : "Balken ziehen verschiebt den Zeitraum."}
            </p>
          )}
        </div>
        <Button look="quiet" className="text-[0.8125rem]" onClick={toToday}>
          Heute
        </Button>
        <Segmented
          compact
          label="Maßstab"
          name="massstab"
          options={SCALE_NAMES}
          value={zoom === null ? scale : null}
          onChange={choose}
        />
      </div>
      <TaskDragArea
        // Bars and names are no lists to drop on. A finger held on a name still opens its menu.
        onDrop={canEdit ? nothing : undefined}
        className="min-w-0"
      >
        <div
          ref={box}
          role="region"
          aria-label="Zeitplan"
          tabIndex={0}
          onScroll={() => {
            const width = dayWidth();
            if (width === 0) return;
            const day = dayAt(range, box.current!.scrollLeft, width);
            held.current = { day, x: 0 };
            look();
          }}
          style={
            {
              "--days": range.length,
              ...(zoom !== null && { "--day": `${zoom}rem` }),
            } as CSSProperties
          }
          // Two fingers change the scale of the chart and not that of the page.
          data-no-edge-back
          className={`border-line relative isolate max-h-[max(20rem,calc(100dvh-var(--top-bar)-14.5rem))] touch-pan-x touch-pan-y scroll-pt-12 overflow-auto overscroll-x-contain border-y [--name:min(9.25rem,45cqi)] focus-visible:-outline-offset-2 max-md:max-h-[max(20rem,calc(100dvh-18rem))] md:[--name:min(16.5rem,45cqi)] ${DAY_WIDTH[scale]}`}
        >
          <div
            aria-hidden="true"
            className="bg-bg border-line sticky top-0 z-6 flex h-12 w-max min-w-full border-b text-xs"
          >
            <div
              ref={corner}
              className="bg-bg border-line sticky left-0 z-1 w-(--name) shrink-0 border-r"
            />
            <div className="relative w-[calc(var(--day)*var(--days))] shrink-0">
              {monthLabels(range, scale, part).map((label) => (
                <span
                  key={label.at}
                  style={place(label)}
                  className="border-line absolute top-0 h-6 overflow-clip border-l leading-6 font-semibold whitespace-nowrap"
                >
                  {/* The month at the edge stays named while it is scrolled out. */}
                  <span className="sticky left-(--name) inline-block px-1.5">
                    {label.text}
                  </span>
                </span>
              ))}
              {dayLabels(range, scale, part).map((label) => (
                <span
                  key={label.at}
                  style={place(label)}
                  className={`absolute top-6 h-6 overflow-hidden pl-1.5 leading-6 whitespace-nowrap tabular-nums ${scale === "days" && range.start + label.at === today ? "text-negative font-semibold" : "text-faint"}`}
                >
                  {label.text}
                </span>
              ))}
            </div>
          </div>
          <div ref={body} className="relative w-max min-w-full pb-2">
            <div
              ref={track}
              aria-hidden="true"
              data-weekends={weekends || undefined}
              style={weekends ? { backgroundImage: WEEKENDS } : undefined}
              className="pointer-events-none absolute inset-y-0 left-(--name) w-[calc(var(--day)*var(--days))]"
            >
              <i
                data-today
                style={{
                  left: `calc(var(--day) * ${today - range.start + 0.5})`,
                }}
                className="bg-negative absolute inset-y-0 z-1 w-0.5 -translate-x-1/2"
              />
              {measured && (
                <Lines lines={lines} bars={bars} measured={measured} />
              )}
            </div>
            <BarDrag
              box={box}
              names={corner}
              dayAtX={(x) =>
                (x - track.current!.getBoundingClientRect().left) / dayWidth()
              }
            >
              {children}
            </BarDrag>
          </div>
        </div>
      </TaskDragArea>
    </div>
  );
}

function Lines({
  lines,
  bars,
  measured: { day, unit, rows },
}: {
  lines: GanttLine[];
  bars: Record<string, ChartBar>;
  measured: Measured;
}) {
  const id = useId();
  const middleOf = ({ at }: ChartBar) => (at + 0.5) * day;
  return (
    <svg className="absolute inset-0 z-1 size-full overflow-visible">
      <defs>
        {[false, true].map((isConflict) => (
          <marker
            key={String(isConflict)}
            id={`${id}-${isConflict}`}
            viewBox="0 0 6 6"
            refX="5"
            refY="3"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
          >
            <path
              d="M0 0L6 3L0 6z"
              className={isConflict ? "fill-negative" : "fill-faint"}
            />
          </marker>
        ))}
      </defs>
      {lines.map(({ from, to, isConflict }) => {
        const [blocker, bar] = [bars[from], bars[to]];
        const [above, own] = [rows[from], rows[to]];
        // What was just added or taken away is not measured yet.
        if (!blocker || !bar || !above || !own) return null;
        const corner = CORNER * unit;
        return (
          <path
            key={`${from} ${to}`}
            data-line={isConflict ? "conflict" : "plain"}
            fill="none"
            strokeWidth="1.5"
            // The colour alone would not tell it to everybody.
            strokeDasharray={isConflict ? "5 3" : undefined}
            className={isConflict ? "stroke-negative" : "stroke-faint"}
            markerEnd={`url(#${id}-${isConflict})`}
            d={linePath(
              {
                x: blocker.milestone
                  ? middleOf(blocker) + corner
                  : (blocker.at + blocker.length) * day,
                y: above.middle,
              },
              {
                x: bar.milestone ? middleOf(bar) - corner : bar.at * day,
                y: own.middle,
              },
              above.height,
            )}
          />
        );
      })}
    </svg>
  );
}
