"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { COLUMN_WIDTH } from "@/lib/views/rules";
import { useColumnLevel } from "./column-menu";
import { DescriptionTip } from "./description-tip";
import { useDisplay, type Display } from "./display-context";
import { clampColumn, isFiltered } from "./display-options";
import { Hint } from "./hint";
import { Icon } from "./icons";
import { Menu } from "./menu";

export type FrameColumn = {
  id: string;
  title: string;
  /** What the column is about, behind a sign at its heading, or also in the menu of the heading. */
  hint?: string;
  /** What is being done to its values, as a sign at its heading. */
  busy?: string;
  /**
   * In CSS pixels at the default text size, as long as none is chosen. Only a table whose columns
   * all have one lets them be changed.
   */
  width?: number;
};

type Widths = Record<string, number>;

const MENU_WIDTH = 40;
const STEP = 16;

const rem = (width: number) => `${width / 16}rem`;
/** CSS pixels at the default text size for those on the screen. */
const unscaled = (pixels: number) =>
  (pixels /
    (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)) *
  16;

/**
 * The table around rows made by the caller, with the headings of its columns. Below a ViewBar each
 * heading is the menu of its column, and its right edge changes the width.
 */
export function TableFrame({
  label,
  name,
  columns,
  menu = false,
  gutter = false,
  lines,
  children,
}: {
  label: string;
  /** The first column. The room that the others leave is its own. */
  name: FrameColumn;
  columns: FrameColumn[];
  /** Whether the rows end with a menu. */
  menu?: boolean;
  /** Whether the rows begin in the margin of the page, see NameCell. */
  gutter?: boolean;
  /**
   * How many lines there are below the headings, for a table that holds only those in sight. Its
   * headings stay at the top of the area that scrolls.
   */
  lines?: number;
  /** Table sections. */
  children: ReactNode;
}) {
  const stays = lines === undefined ? "" : "md:bg-bg md:sticky md:top-0 md:z-4";
  const display = useDisplay();
  const root = useRef<HTMLTableElement>(null);
  // Only the browser knows a width while it is dragged; the address gets it at the end.
  const [dragged, setDragged] = useState<Widths | null>(null);
  const widths = dragged ?? display?.options.widths ?? {};
  const all = [name, ...columns];
  const isFixed = all.every(({ width }) => width !== undefined);
  const widthOf = ({ id, width }: FrameColumn) => widths[id] ?? width!;

  // What was chosen in a heading can move it or take it away, and the focus must not go with it.
  const used = useRef<string | null>(null);
  const shown = columns.map(({ id }) => id).join();
  useEffect(() => {
    const id = used.current;
    used.current = null;
    if (id === null || document.activeElement !== document.body) return;
    const button =
      root.current!.querySelector<HTMLElement>(
        `th[data-column="${CSS.escape(id)}"] button`,
      ) ?? root.current!.querySelector<HTMLElement>("thead button");
    button?.focus({ preventScroll: true });
  }, [shown]);

  /** The name keeps the width it has, or the edge would not follow the pointer. */
  function current(): Widths {
    const heading = root.current!.querySelector<HTMLElement>("th")!;
    const width = unscaled(heading.offsetWidth) || name.width!;
    return { [name.id]: clampColumn(width), ...display!.options.widths };
  }

  const heading = (column: FrameColumn, isName: boolean) => {
    const { id, title, hint } = column;
    const { options } = display ?? {};
    // Without a width of its own the name takes what is left.
    const width =
      isFixed && (!isName || widths[id]) ? widthOf(column) : undefined;
    return (
      <th
        key={id}
        role="columnheader"
        scope="col"
        data-column={id}
        // Without what its button and edge are called.
        aria-label={title}
        aria-sort={
          options?.sort === id
            ? options.descending
              ? "descending"
              : "ascending"
            : undefined
        }
        style={
          width === undefined
            ? undefined
            : ({ "--width": rem(width) } as CSSProperties)
        }
        className={`relative font-normal whitespace-nowrap md:w-(--width) ${stays} ${stays && isName ? "md:z-5!" : ""} ${isName ? `bg-bg md:z-2 md:@min-[36rem]:sticky md:@min-[36rem]:left-0 ${gutter ? "px-2 md:pl-8" : "px-2"}` : "px-2.5"}`}
      >
        {display ? (
          <>
            <Heading
              display={display}
              column={column}
              onUse={() => (used.current = id)}
            />
            <span className="md:hidden">{title}</span>
          </>
        ) : (
          <>
            {title}
            {column.busy && <Busy>{column.busy}</Busy>}
            {hint && <Hint title={title}>{hint}</Hint>}
          </>
        )}
        {display && isFixed && (
          <Grip
            title={title}
            width={widthOf(column)}
            onStart={() => {
              const now = current();
              setDragged(now);
              return now[id] ?? widthOf(column);
            }}
            onMove={(next) =>
              setDragged((before) => ({ ...before, [id]: next }))
            }
            onEnd={(isKept) => {
              if (isKept && dragged) {
                display.onChange({ ...display.options, widths: dragged });
              }
              setDragged(null);
            }}
          />
        )}
      </th>
    );
  };

  return (
    <table
      ref={root}
      role="table"
      aria-label={label}
      aria-rowcount={lines === undefined ? undefined : lines + 1}
      style={
        isFixed
          ? ({
              "--table": rem(
                all.reduce(
                  (sum, column) => sum + widthOf(column),
                  menu ? MENU_WIDTH : 0,
                ),
              ),
            } as CSSProperties)
          : undefined
      }
      className={`w-full border-separate border-spacing-0 text-sm tabular-nums max-md:block ${isFixed ? "md:min-w-(--table) md:table-fixed" : ""}`}
    >
      <thead role="rowgroup" className="max-md:sr-only">
        <tr
          role="row"
          aria-rowindex={lines === undefined ? undefined : 1}
          className="text-faint h-8 text-left text-xs"
        >
          {heading(name, true)}
          {columns.map((column) => heading(column, false))}
          {menu && (
            <th
              role="columnheader"
              scope="col"
              // Takes what is left once the name has a width of its own.
              className={`${stays} ${isFixed && widths[name.id] ? "" : "w-10"}`}
            >
              <span className="sr-only">Aktionen</span>
            </th>
          )}
        </tr>
      </thead>
      {children}
    </table>
  );
}

const Busy = ({ children }: { children: string }) => (
  <span data-tip={children} className="flex shrink-0">
    <Icon name="clock" className="size-3.5" />
    <span className="sr-only">, {children}</span>
  </span>
);

/** The title as the button of a menu with what the column offers, if there is anything. */
function Heading({
  display,
  column: { id, title, hint, busy },
  onUse,
}: {
  display: Display;
  column: FrameColumn;
  onUse: () => void;
}) {
  const { options } = display;
  const level = useColumnLevel({ ...display, column: id });
  const isSorted = options.sort === id;
  const signs = (
    <>
      {busy && <Busy>{busy}</Busy>}
      {isSorted && (
        <Icon
          name={options.descending ? "down" : "up"}
          className="size-3.5 shrink-0"
        />
      )}
      {isFiltered(options, id) && (
        <span data-tip="Gefiltert" className="flex shrink-0">
          <Icon name="filter" className="size-3.5" />
          <span className="sr-only">, gefiltert</span>
        </span>
      )}
    </>
  );
  if (level.items.length === 0) {
    return (
      <span className="truncate max-md:hidden">
        {title}
        {signs}
      </span>
    );
  }
  return (
    <DescriptionTip text={hint} className="group/heading flex max-md:hidden">
      <Menu
        label={level.label}
        look="quiet"
        className={`-ml-1.5 min-w-0! justify-start! gap-1! px-1.5! font-normal! focus-visible:-outline-offset-2 ${isSorted ? "text-fg!" : ""}`}
        items={level.items}
        onSelect={(item) => {
          onUse();
          level.select(item);
        }}
        onToggle={(isOpen) => {
          if (!isOpen) level.reset();
        }}
        searchable
        lookup={level.lookup}
        footer={level.footer}
        description={level.description}
      >
        <span className="min-w-0 truncate">{title}</span>
        {hint && <Icon name="info" className="size-3.5 shrink-0" />}
        {signs}
        <Icon
          name="more"
          className="size-3.5 shrink-0 opacity-0 group-focus-within/heading:opacity-100 group-hover/heading:opacity-100 pointer-coarse:opacity-100"
        />
      </Menu>
    </DescriptionTip>
  );
}

/** The right edge of a heading, to drag or to move with the arrow keys. */
function Grip({
  title,
  width,
  onStart,
  onMove,
  onEnd,
}: {
  title: string;
  width: number;
  /** Returns the width the column has on the screen. */
  onStart: () => number;
  onMove: (width: number) => void;
  /** `isKept`: the width is another one, and not taken back. */
  onEnd: (isKept: boolean) => void;
}) {
  const drag = useRef<{ from: number; now: number; x?: number } | null>(null);
  function start(x?: number) {
    const from = onStart();
    drag.current = { from, now: from, x };
    return drag.current;
  }
  function move(on: NonNullable<typeof drag.current>, next: number) {
    on.now = clampColumn(next);
    onMove(on.now);
  }
  function end(isKept: boolean) {
    if (!drag.current) return;
    const { from, now } = drag.current;
    drag.current = null;
    onEnd(isKept && from !== now);
  }
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Breite von ${title}`}
      aria-valuenow={width}
      aria-valuemin={COLUMN_WIDTH.min}
      aria-valuemax={COLUMN_WIDTH.max}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Escape") return end(false);
        const step = { ArrowLeft: -STEP, ArrowRight: STEP }[event.key];
        if (!step) return;
        event.preventDefault();
        const on = drag.current ?? start();
        move(on, on.now + step);
      }}
      onKeyUp={() => end(true)}
      onBlur={() => end(true)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // No text selection while dragging.
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        start(event.clientX);
      }}
      onPointerMove={(event) => {
        const on = drag.current;
        if (on?.x === undefined) return;
        move(on, on.from + unscaled(event.clientX - on.x));
      }}
      onPointerCancel={() => end(false)}
      onLostPointerCapture={() => end(true)}
      className="hover:after:bg-accent focus-visible:after:bg-accent absolute inset-y-0 -right-1 z-1 w-2 cursor-col-resize touch-none after:absolute after:inset-y-1.5 after:left-[3px] after:w-0.5 focus-visible:outline-none max-md:hidden pointer-coarse:-right-3 pointer-coarse:w-6 pointer-coarse:after:left-[11px]"
    />
  );
}
