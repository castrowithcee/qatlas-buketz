"use client";

import { createContext, useContext, type ReactNode } from "react";
import {
  colorOf,
  type ChartColor,
  type ChartDrawing,
  type ChartMark,
} from "./drawing";

export type ChartScene = {
  drawing: ChartDrawing;
  /** Whether pressing a mark leads anywhere. */
  canPick: boolean;
  /** The one mark that the tab key reaches, see markKey. */
  current: string | null;
};
export const ChartContext = createContext<ChartScene | null>(null);
export const useScene = () => useContext(ChartContext)!;

export const markKey = ({ part, series }: ChartMark) =>
  JSON.stringify([part?.key, series?.key]);

/** What a mark is called and says, for the tooltip and for whoever does not see it. */
function wordsOf(
  { title, summary, format, countText }: ChartDrawing,
  { part, series, count, amount }: ChartMark,
) {
  const names = [part?.label, series?.label].filter(Boolean).join(", ");
  return {
    name: names || title,
    value: amount === null ? "Kein Wert" : format(amount),
    more: summary === "count" ? "" : countText(count),
  };
}

/** What the chart finds its marks by, whatever element they are. */
export function markData(drawing: ChartDrawing, mark: ChartMark) {
  const { name, value, more } = wordsOf(drawing, mark);
  return {
    "data-mark": markKey(mark),
    "data-value": value,
    "data-text": more ? `${name}, ${more}` : name,
  };
}

/** A part of the chart, and a button where it leads to what stands behind it. The size is up to the caller. */
export function Mark({
  mark,
  className = "",
  style,
  children,
}: {
  mark: ChartMark;
  className?: string;
  style?: React.CSSProperties;
  children?: ReactNode;
}) {
  const { drawing, canPick, current } = useScene();
  const shared = { ...markData(drawing, mark), style };
  if (!canPick) {
    return (
      <span {...shared} className={className}>
        {children}
      </span>
    );
  }
  const { name, value, more } = wordsOf(drawing, mark);
  return (
    <button
      type="button"
      {...shared}
      data-group={mark.part?.key}
      data-second={mark.series?.key}
      tabIndex={markKey(mark) === current ? 0 : -1}
      aria-label={`${name}: ${value}${more && `, ${more}`}, Einträge zeigen`}
      className={className}
    >
      {children}
    </button>
  );
}

export function Swatch({ color }: { color: ChartColor }) {
  return (
    <span
      aria-hidden="true"
      style={{ background: colorOf(color) }}
      className="size-3 shrink-0 rounded-[0.1875rem] forced-color-adjust-none"
    />
  );
}
