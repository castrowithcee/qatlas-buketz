"use client";

import type { ReactNode } from "react";
import {
  axisOf,
  colorOf,
  isInRing,
  isStacked,
  marksOf,
  placeOn,
  type ChartDrawing,
  type ChartMark,
  type ChartPart,
} from "./drawing";
import { Mark, markData, markKey, Swatch, useScene } from "./mark";

/** So many columns say their amounts themselves, more have them at an axis. */
const LABELLED = 8;
const HEIGHT = "h-55";
const LABEL = "text-[0.8125rem] font-[550] whitespace-nowrap tabular-nums";
/** Between two colors that touch, in CSS pixels. */
const GAP = 2;

const placedIn = ({ parts }: ChartDrawing) =>
  parts.filter(({ isAside }) => !isAside);

/** All that the axis has to reach. */
function amountsIn(drawing: ChartDrawing, isWhole: boolean): number[] {
  return placedIn(drawing).flatMap(({ amount, split }) =>
    (split && !isWhole ? split.map((one) => one.amount) : [amount]).flatMap(
      (one) => one ?? [],
    ),
  );
}

/** How a chart with one mark for each amount, or with one stack for each part, lays them out. */
function useLayout() {
  const { drawing } = useScene();
  const stacked = isStacked(drawing);
  const axis = axisOf(amountsIn(drawing, stacked), drawing.summary === "count");
  const parts = placedIn(drawing);
  const marks = marksOf(drawing);
  const marksIn = (part: ChartPart) => marks.filter((one) => one.part === part);
  return { drawing, stacked, axis, at: placeOn(axis), parts, marksIn };
}

/** The places of the segments of a stack, from its beginning on. */
function stackOf(marks: ChartMark[], at: (amount: number) => number) {
  let below = 0;
  return marks.map((mark) => {
    const start = at(below);
    below += mark.amount ?? 0;
    return { mark, start, size: at(below) - start };
  });
}

const lines = (axis: number[], at: (amount: number) => number, all: boolean) =>
  (all ? axis : [0]).map((tick) => (
    <span
      key={tick}
      aria-hidden="true"
      style={{ bottom: `${at(tick)}%` }}
      className={`absolute inset-x-0 border-t ${tick === 0 ? "border-control" : "border-line"}`}
    />
  ));

/** What columns and lines share: the axis, the names below, and all of it moving within the chart when it is long. */
function Upright({
  axis,
  at,
  parts,
  hasAxis,
  width,
  children,
}: {
  axis: number[];
  at: (amount: number) => number;
  parts: ChartPart[];
  hasAxis: boolean;
  /** Of one part, in rem. */
  width: number;
  children: ReactNode;
}) {
  const { drawing } = useScene();
  const columns = {
    gridTemplateColumns: `repeat(${parts.length}, minmax(0, 1fr))`,
  };
  return (
    <div className="scroll-pl-16 overflow-x-auto">
      <div className="flex w-max min-w-full items-start pt-6">
        {hasAxis && (
          <div
            aria-hidden="true"
            className={`bg-bg text-faint sticky left-0 z-1 flex shrink-0 flex-col-reverse justify-between pr-2.5 text-right text-xs tabular-nums ${HEIGHT}`}
          >
            {axis.map((tick) => (
              <span
                key={tick}
                className="flex h-0 items-center justify-end whitespace-nowrap"
              >
                {drawing.format(tick, true)}
              </span>
            ))}
          </div>
        )}
        {/* Without a width of its own long names below cannot stretch it. */}
        <div
          className="w-0 grow"
          style={{ minWidth: `${parts.length * width}rem` }}
        >
          <div className={`relative grid ${HEIGHT}`} style={columns}>
            {lines(axis, at, hasAxis)}
            {children}
          </div>
          <div
            aria-hidden="true"
            className={`text-muted grid text-center text-xs ${axis[0]! < 0 && !hasAxis ? "pt-6" : "pt-1.5"}`}
            style={columns}
          >
            {parts.map(({ key, label, short = label }) => (
              <span
                key={key}
                data-tip={label}
                className="line-clamp-3 px-0.5 wrap-anywhere hyphens-auto"
              >
                {short}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function Columns() {
  const { drawing, stacked, axis, at, parts, marksIn } = useLayout();
  const { series, format } = drawing;
  const isSplit = series !== undefined && !stacked;
  const hasLabels = !isSplit && parts.length <= LABELLED;
  const zero = at(0);
  /** Above what is there, or below what is less than nothing. */
  const label = ({ amount }: ChartPart) =>
    hasLabels &&
    amount !== null && (
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute left-1/2 -translate-x-1/2 ${LABEL}`}
        style={
          amount < 0
            ? { top: `calc(${100 - at(amount)}% + 0.25rem)` }
            : { bottom: `calc(${at(amount)}% + 0.25rem)` }
        }
      >
        {format(amount, true)}
      </span>
    );
  return (
    <Upright
      {...{ axis, at, parts }}
      hasAxis={!hasLabels}
      width={isSplit ? Math.max(3.625, series.length * 0.75 + 1) : 3.625}
    >
      {parts.map((part) => {
        const own = marksIn(part);
        return (
          <div
            key={part.key}
            data-cell
            className={`hover:bg-raise/60 rounded-control relative flex h-full justify-center ${isSplit ? "px-2" : ""}`}
          >
            {stacked
              ? stackOf(own, at).map(({ mark, start, size }, n) => (
                  <Mark
                    key={markKey(mark)}
                    mark={mark}
                    className={`absolute left-1/2 min-h-px w-6 max-w-[70%] min-w-0 -translate-x-1/2 forced-color-adjust-none hover:brightness-110 focus-visible:z-1 focus-visible:outline-offset-1 ${n === own.length - 1 ? "rounded-t" : ""}`}
                    style={{
                      background: colorOf(mark.series!.color),
                      bottom: `${start}%`,
                      height:
                        n === own.length - 1
                          ? `${size}%`
                          : `calc(${size}% - ${GAP}px)`,
                    }}
                  />
                ))
              : own.map((mark) => {
                  const amount = mark.amount ?? 0;
                  const { color } = mark.series ?? part;
                  return (
                    <Mark
                      key={markKey(mark)}
                      mark={mark}
                      className={`group/mark rounded-control relative h-full min-h-0 min-w-0 focus-visible:-outline-offset-2 ${isSplit ? "max-w-6 flex-1 px-px" : "w-full"}`}
                    >
                      {mark.amount !== null && (
                        <span
                          data-bar
                          className={`absolute left-1/2 min-h-px -translate-x-1/2 forced-color-adjust-none group-hover/mark:brightness-110 ${isSplit ? "w-[calc(100%-2px)]" : "w-6 max-w-[70%]"} ${amount < 0 ? "rounded-b" : "rounded-t"}`}
                          style={{
                            background: colorOf(color),
                            bottom: `${Math.min(zero, at(amount))}%`,
                            height: `${Math.abs(at(amount) - zero)}%`,
                          }}
                        />
                      )}
                    </Mark>
                  );
                })}
            {label(part)}
          </div>
        );
      })}
    </Upright>
  );
}

export function Bars() {
  const { drawing, stacked, at, parts, marksIn } = useLayout();
  const zero = at(0);
  const isSplit = drawing.series !== undefined && !stacked;
  /** The bar fills its room up to here, so that the amount beside the longest one fits. */
  const track = "relative mr-20 min-h-6 max-md:mr-17";
  const line = (
    <span
      aria-hidden="true"
      style={{ left: `${zero}%` }}
      className="border-control absolute inset-y-0 border-l"
    />
  );
  const amountOf = (amount: number | null) => (
    <span
      aria-hidden="true"
      className={`absolute top-1/2 -translate-y-1/2 pl-2 ${LABEL}`}
      // What is less than nothing leaves the other side free.
      style={{ left: `${Math.max(zero, at(amount ?? 0))}%` }}
    >
      {amount === null ? "Kein Wert" : drawing.format(amount, true)}
    </span>
  );
  const row =
    "grid w-full items-stretch gap-x-3 text-left @min-[18rem]:grid-cols-[6.5rem_minmax(0,1fr)] md:@min-[18rem]:grid-cols-[9.5rem_minmax(0,1fr)]";
  const name = ({ label }: ChartPart) => (
    <span
      data-tip={label}
      className="text-muted line-clamp-2 self-center wrap-anywhere"
    >
      {label}
    </span>
  );
  const bar = (mark: ChartMark, color: ChartPart["color"], height: string) => {
    const amount = mark.amount ?? 0;
    return (
      <span
        data-bar
        className={`absolute top-1/2 min-w-px -translate-y-1/2 forced-color-adjust-none group-hover/mark:brightness-110 ${height} ${amount < 0 ? "rounded-l" : "rounded-r"}`}
        style={{
          background: colorOf(color),
          left: `${Math.min(zero, at(amount))}%`,
          width: `${Math.abs(at(amount) - zero)}%`,
        }}
      />
    );
  };
  const tall = "min-h-8 pointer-coarse:min-h-11";
  return (
    <div className="@container flex max-w-3xl flex-col">
      {parts.map((part) => {
        const own = marksIn(part);
        if (!drawing.series) {
          return own.map((mark) => (
            <Mark
              key={part.key}
              mark={mark}
              className={`group/mark hover:bg-raise rounded-control focus-visible:-outline-offset-2 ${tall} ${row}`}
            >
              {name(part)}
              <span className={track}>
                {line}
                {mark.amount !== null && bar(mark, part.color, "h-4.5")}
                {amountOf(mark.amount)}
              </span>
            </Mark>
          ));
        }
        return (
          <div key={part.key} className={`${row} ${isSplit ? "py-1.5" : ""}`}>
            {name(part)}
            {isSplit ? (
              <div data-cell className={`${track} flex flex-col`}>
                {line}
                {own.map((mark) => (
                  <Mark
                    key={markKey(mark)}
                    mark={mark}
                    className="group/mark relative h-4 min-h-0 w-full"
                  >
                    {bar(mark, mark.series!.color, "h-3")}
                    {amountOf(mark.amount)}
                  </Mark>
                ))}
              </div>
            ) : (
              <div data-cell className={`${track} ${tall}`}>
                {line}
                {stackOf(own, at).map(({ mark, start, size }, n) => (
                  <Mark
                    key={markKey(mark)}
                    mark={mark}
                    className={`absolute top-1/2 h-4.5 min-h-0 min-w-px -translate-y-1/2 forced-color-adjust-none hover:brightness-110 focus-visible:z-1 focus-visible:outline-offset-1 ${n === own.length - 1 ? "rounded-r" : ""}`}
                    style={{
                      background: colorOf(mark.series!.color),
                      left: `${start}%`,
                      width:
                        n === own.length - 1
                          ? `${size}%`
                          : `calc(${size}% - ${GAP}px)`,
                    }}
                  />
                ))}
                {amountOf(part.amount)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

type Point = { x: number; y: number };
/** The parts of a line between its gaps. */
function runsOf(
  amounts: (number | null)[],
  at: (amount: number) => number,
): Point[][] {
  const runs: Point[][] = [[]];
  amounts.forEach((amount, n) => {
    if (amount === null) return void runs.push([]);
    const x = ((n + 0.5) / amounts.length) * 100;
    runs.at(-1)!.push({ x, y: 100 - at(amount) });
  });
  return runs.filter((run) => run.length > 0);
}
const pathOf = (run: Point[]) =>
  `M${run.map(({ x, y }) => `${x} ${y}`).join("L")}`;

export function Line() {
  const { drawing, axis, at, parts, marksIn } = useLayout();
  const { series, format } = drawing;
  const floor = 100 - at(0);
  const all = series
    ? series.map(({ key, color }, n) => ({
        key,
        color,
        amounts: parts.map(({ split }) => split?.[n]?.amount ?? null),
      }))
    : [
        {
          key: "",
          color: "blue" as const,
          amounts: parts.map(({ amount }) => amount),
        },
      ];
  const last = parts.findLast(({ amount }) => amount !== null);
  return (
    <Upright {...{ axis, at, parts }} hasAxis width={3.625}>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full overflow-visible forced-color-adjust-none"
      >
        {all.map(({ key, color, amounts }) =>
          runsOf(amounts, at).map((run) => (
            <g key={`${key} ${run[0]!.x}`}>
              {!series && (
                <path
                  d={`${pathOf(run)}L${run.at(-1)!.x} ${floor}L${run[0]!.x} ${floor}Z`}
                  style={{ fill: colorOf(color), opacity: 0.1 }}
                />
              )}
              <path
                d={pathOf(run)}
                vectorEffect="non-scaling-stroke"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                style={{ fill: "none", stroke: colorOf(color) }}
              />
            </g>
          )),
        )}
      </svg>
      {parts.map((part) => (
        <div
          key={part.key}
          data-cell
          className="hover:before:border-control relative h-full hover:before:absolute hover:before:inset-y-0 hover:before:left-1/2 hover:before:border-l"
        >
          {marksIn(part).map((mark) => (
            <Mark
              key={markKey(mark)}
              mark={mark}
              className="ring-bg absolute left-1/2 size-2.5 min-h-0 min-w-0 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 forced-color-adjust-none hover:z-1 hover:brightness-110 focus-visible:z-1 focus-visible:outline-offset-2"
              style={{
                background: colorOf(mark.series?.color ?? part.color),
                bottom: `${at(mark.amount!)}%`,
              }}
            />
          ))}
          {!series && part === last && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute left-1/2 -translate-x-1/2 ${LABEL}`}
              style={{ bottom: `calc(${at(part.amount!)}% + 0.5rem)` }}
            >
              {format(part.amount!, true)}
            </span>
          )}
        </div>
      ))}
    </Upright>
  );
}

const share = new Intl.NumberFormat("de-DE", {
  style: "percent",
  maximumFractionDigits: 0,
});
/** Something is never nothing. */
const shareText = (part: number) =>
  part < 0.005 ? "< 1 %" : share.format(part);

export function Ring() {
  const { drawing } = useScene();
  const { format, summary, total, parts } = drawing;
  const marks = marksOf(drawing);
  const sum = marks.reduce((all, { amount }) => all + amount!, 0);
  const starts = marks.map((_, n) =>
    marks.slice(0, n).reduce((all, { amount }) => all + amount!, 0),
  );
  const left = parts.filter((part) => !isInRing(part));
  return (
    <>
      {marks.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4 max-md:justify-center">
          <div className="relative aspect-square w-50 max-w-full shrink-0">
            <svg
              viewBox="0 0 100 100"
              aria-hidden="true"
              className="size-full overflow-visible forced-color-adjust-none"
            >
              {marks.map((mark, n) => {
                const size = (mark.amount! / sum) * 100;
                // A sliver stays in sight.
                const gap = marks.length > 1 ? 0.5 : 0;
                return (
                  <circle
                    key={markKey(mark)}
                    {...markData(drawing, mark)}
                    cx="50"
                    cy="50"
                    r="40"
                    pathLength="100"
                    strokeDasharray={`${Math.max(0.4, size - gap)} 100`}
                    strokeDashoffset={-(starts[n]! / sum) * 100}
                    transform="rotate(-90 50 50)"
                    className="fill-none stroke-15 hover:stroke-18"
                    style={{
                      stroke: colorOf(mark.part!.color),
                      pointerEvents: "stroke",
                    }}
                  />
                );
              })}
            </svg>
            {summary !== "average" && total.amount !== null && (
              <span className="pointer-events-none absolute inset-0 grid place-content-center text-center">
                <b className="text-lg font-semibold tabular-nums">
                  {format(total.amount, true)}
                </b>
                <span className="text-muted text-xs">Gesamt</span>
              </span>
            )}
          </div>
          <div className="flex max-w-96 min-w-0 flex-[1_1_16rem] flex-col">
            {marks.map((mark) => (
              <Mark
                key={markKey(mark)}
                mark={mark}
                className="hover:bg-raise rounded-control grid min-h-8.5 w-full grid-cols-[auto_minmax(0,1fr)_auto_minmax(2.75rem,auto)] items-center gap-2.5 px-1.5 text-left focus-visible:-outline-offset-2 pointer-coarse:min-h-11"
              >
                <Swatch color={mark.part!.color} />
                <span className="wrap-anywhere">{mark.part!.label}</span>
                <span className="font-[550] tabular-nums">
                  {format(mark.amount!, true)}
                </span>
                <span className="text-muted text-right text-xs tabular-nums">
                  {summary !== "average" && shareText(mark.amount! / sum)}
                </span>
              </Mark>
            ))}
          </div>
        </div>
      )}
      {left.length > 0 && (
        <p className="text-muted text-sm">
          Ein Ring zeigt nur Werte über 0. Nicht dabei:{" "}
          {left
            .map(
              ({ label, amount }) =>
                `${label} (${amount === null ? "kein Wert" : format(amount)})`,
            )
            .join(", ")}
          .
        </p>
      )}
    </>
  );
}

/** A single number, as large as it deserves. */
export function Figure() {
  const { drawing } = useScene();
  const { total, format, caption } = drawing;
  return (
    <div className="flex flex-col items-start gap-1">
      <Mark
        mark={total}
        className="hover:bg-raise rounded-control min-h-target -ml-2 px-2 text-left text-4xl font-semibold wrap-anywhere tabular-nums"
      >
        {total.amount === null ? "Kein Wert" : format(total.amount)}
      </Mark>
      {caption && <p className="text-muted text-sm">{caption}</p>}
    </div>
  );
}
