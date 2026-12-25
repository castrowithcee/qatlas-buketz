"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { placeBox } from "../place-box";
import {
  isEmpty,
  marksOf,
  type ChartDrawing,
  type ChartPart,
  type ChartPick,
} from "./drawing";
import { ChartContext, markKey, Swatch } from "./mark";
import { Bars, Columns, Figure, Line, Ring } from "./plots";
import { ValueTable } from "./value-table";

export type { ChartDrawing, ChartPick } from "./drawing";

const PLOT = {
  column: Columns,
  bar: Bars,
  line: Line,
  ring: Ring,
  number: Figure,
};

type Box = { left: number; right: number; top: number; bottom: number };
type Tip = { key: string; value: string; text: string; beside: Box };

/** The mark below the pointer, else the nearest one of the same part: some are too small to hit. */
function markAt({ target, clientX, clientY }: MouseEvent) {
  const element = target as Element;
  const own = element.closest<HTMLElement | SVGElement>("[data-mark]");
  if (own) return own;
  let nearest: HTMLElement | undefined;
  let least = Infinity;
  for (const mark of element
    .closest("[data-cell]")
    ?.querySelectorAll<HTMLElement>("[data-mark]") ?? []) {
    const { left, right, top, bottom } = mark.getBoundingClientRect();
    const away = Math.hypot(
      Math.max(left - clientX, 0, clientX - right),
      Math.max(top - clientY, 0, clientY - bottom),
    );
    if (away < least) [nearest, least] = [mark, away];
  }
  return nearest;
}

const buttonsIn = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>("button[data-mark]"),
];

/** Which mark an arrow leads to. Without series all of them stand in one row. */
function nextMark(
  marks: HTMLElement[],
  now: HTMLElement,
  key: string,
  isUpright: boolean,
): HTMLElement | undefined {
  if (key === "Home") return marks[0];
  if (key === "End") return marks.at(-1);
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
  if (!step) return undefined;
  const at = marks.indexOf(now);
  const ahead = step > 0 ? marks.slice(at + 1) : marks.slice(0, at).reverse();
  const { group, second } = now.dataset;
  if (second === undefined) return ahead[0];
  const isAlong =
    key === "ArrowRight" || key === "ArrowLeft" ? isUpright : !isUpright;
  if (!isAlong) return ahead.find((mark) => mark.dataset.group === group);
  const next = ahead.find((mark) => mark.dataset.group !== group);
  return (
    ahead.find(
      ({ dataset }) =>
        dataset.group === next?.dataset.group && dataset.second === second,
    ) ?? next
  );
}

/** What has no place in the drawing, in words. */
function Asides({
  drawing: { format, countText },
  parts,
  onPick,
}: {
  drawing: ChartDrawing;
  parts: ChartPart[];
  onPick?: (pick: ChartPick) => void;
}) {
  return (
    <ul className="text-muted flex flex-wrap gap-x-4 text-sm">
      {parts.map(({ key, label, amount, count }) => {
        const text = `${label}: ${amount === null ? "kein Wert" : format(amount)}`;
        return (
          <li key={key}>
            {onPick ? (
              <button
                type="button"
                onClick={() => onPick({ group: key })}
                aria-label={`${text}, ${countText(count)}, Einträge zeigen`}
                className="hover:text-fg text-left underline"
              >
                {text}
              </button>
            ) : (
              text
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Draws a chart of finished numbers, with the same numbers as a table below it. It knows neither where they come
 * from nor what stands behind them: `onPick` is told which part was pressed, and without it nothing can be.
 */
export function Chart({
  drawing,
  onPick,
}: {
  /** The same object as long as it says the same. */
  drawing: ChartDrawing;
  onPick?: (pick: ChartPick) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const { kind, title, parts, series } = drawing;
  const marks = useMemo(
    () => new Map(marksOf(drawing).map((mark) => [markKey(mark), mark])),
    [drawing],
  );
  // One stop for the tab key, the arrows lead to the others.
  const current =
    focused !== null && marks.has(focused)
      ? focused
      : (marks.keys().next().value ?? null);
  const canPick = onPick !== undefined;
  const scene = useMemo(
    () => ({ drawing, canPick, current }),
    [drawing, canPick, current],
  );

  useEffect(() => {
    if (!tip) return;
    box.current!.showPopover?.();
    placeBox(box.current!, tip.beside, "above");
    const hide = () => setTip(null);
    const onKey = ({ key }: globalThis.KeyboardEvent) => {
      if (key === "Escape") hide();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
    };
  }, [tip]);

  function tell(mark: HTMLElement | SVGElement, beside?: Box) {
    const { mark: key = "", value = "", text = "" } = mark.dataset;
    if (tip?.key === key) return;
    const bar = mark.querySelector("[data-bar]") ?? mark;
    setTip({ key, value, text, beside: beside ?? bar.getBoundingClientRect() });
  }
  function press(event: MouseEvent) {
    const key = markAt(event)?.dataset.mark;
    const mark = key === undefined ? undefined : marks.get(key);
    if (!mark || !onPick) return;
    // Where the focus returns to from what this opens. Not every browser gives it to what was pressed.
    buttonsIn(root.current!)
      .find(({ dataset }) => dataset.mark === key)
      ?.focus({ preventScroll: true });
    setTip(null);
    onPick({ group: mark.part?.key, second: mark.series?.key });
  }
  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const marks = buttonsIn(root.current!);
    const now = marks.find((mark) => mark === document.activeElement);
    const next = now && nextMark(marks, now, event.key, kind !== "bar");
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  const Plot = PLOT[kind];
  const isToolbar = canPick && marks.size > 1;
  const asides = parts.filter(({ isAside }) => isAside);
  if (isEmpty(drawing) && kind !== "number") {
    return (
      <p className="text-muted py-5 text-sm">Dazu gibt es noch keine Werte.</p>
    );
  }
  return (
    <ChartContext value={scene}>
      <div className="flex min-w-0 flex-col gap-3.5">
        <div
          ref={root}
          role={isToolbar ? "toolbar" : "group"}
          aria-label={title}
          aria-orientation={
            isToolbar && (kind === "bar" || kind === "ring")
              ? "vertical"
              : undefined
          }
          onClick={press}
          onKeyDown={move}
          onPointerMove={(event) => {
            if (event.pointerType === "touch") return;
            const mark = markAt(event);
            if (!mark) return setTip(null);
            const { clientX: x, clientY: y } = event;
            // The box of an arc is that of the whole ring.
            tell(
              mark,
              mark instanceof SVGElement
                ? { left: x, right: x, top: y - 8, bottom: y + 16 }
                : undefined,
            );
          }}
          onPointerLeave={() => setTip(null)}
          onFocus={({ target }) => {
            const mark = target.closest<HTMLElement>("button[data-mark]");
            if (!mark) return;
            setFocused(mark.dataset.mark!);
            if (mark.matches(":focus-visible")) tell(mark);
          }}
          onBlur={() => setTip(null)}
          className="flex min-w-0 flex-col gap-3.5"
        >
          <Plot />
        </div>
        {series && (
          <ul
            aria-label="Legende"
            className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm"
          >
            {series.map(({ key, label, color, amount }) => (
              <li key={key} className="flex min-w-0 items-center gap-2">
                <Swatch color={color} />
                <span className="min-w-0 wrap-anywhere">{label}</span>
                <span className="text-muted tabular-nums">
                  {amount === null ? "–" : drawing.format(amount, true)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {asides.length > 0 && (
          <Asides drawing={drawing} parts={asides} onPick={onPick} />
        )}
        {kind !== "number" && <ValueTable drawing={drawing} />}
      </div>
      {tip && kind !== "number" && (
        <span
          ref={box}
          popover="manual"
          role="tooltip"
          aria-hidden="true"
          className="border-line bg-surface text-fg rounded-box pointer-events-none fixed inset-auto m-0 max-w-[min(18rem,calc(100vw-1rem))] border px-2.5 py-1.5 text-sm wrap-anywhere shadow-lg"
        >
          <b className="block font-semibold tabular-nums">{tip.value}</b>
          <span className="text-muted">{tip.text}</span>
        </span>
      )}
    </ChartContext>
  );
}
