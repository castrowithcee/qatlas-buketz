import type { ChartKind } from "@/lib/bases/rules";

/** A chart as numbers and words, and what follows from them alone. Without any idea of where they come from. */

/** See globals.css, in the order in which neighbours can be told apart. */
export const CHART_COLORS = [
  "blue",
  "orange",
  "aqua",
  "yellow",
  "magenta",
  "green",
  "violet",
  "red",
] as const;
export type ChartColor = (typeof CHART_COLORS)[number] | "neutral";
export const colorOf = (color: ChartColor) => `var(--chart-${color})`;

export type ChartAmount = {
  /** How many entries it was made of. */
  count: number;
  /** What is drawn, null without any value. */
  amount: number | null;
};
/** One line, or one color within the columns and bars. */
export type ChartSeries = ChartAmount & {
  /** What onPick names it by. */
  key: string;
  label: string;
  color: ChartColor;
};
export type ChartPart = ChartSeries & {
  /** The label where there is little room. */
  short?: string;
  /** Has no place in the drawing and stands below it. */
  isAside?: boolean;
  /** One for each of the series, in their order. */
  split?: ChartAmount[];
};
export type ChartDrawing = {
  kind: ChartKind;
  /** Names the whole. */
  title: string;
  /** What the parts are, over them in the table. */
  groupLabel: string;
  /** What the amounts are. */
  amountLabel: string;
  /** Below a single number. */
  caption?: string;
  /** Amounts of a count are the entries themselves. Averages add up to nothing. */
  summary: "count" | "sum" | "average";
  /** In their order. None for a single number. */
  parts: ChartPart[];
  series?: ChartSeries[];
  total: ChartAmount;
  /** Short for the drawing alone, which has little room. */
  format: (amount: number, isShort?: boolean) => string;
  /** Such as "3 Einträge". */
  countText: (count: number) => string;
};

/** What stands behind a mark: a part, a series, both, or with neither the whole. */
export type ChartPick = { group?: string; second?: string };
export type ChartMark = ChartAmount & {
  part?: ChartPart;
  series?: ChartSeries;
};

/** Null for what the chart does not have, or not any more. */
export function markOf(
  { parts, series = [], total }: ChartDrawing,
  { group, second }: ChartPick,
): ChartMark | null {
  const part = parts.find(({ key }) => key === group);
  const at = series.findIndex(({ key }) => key === second);
  if (group !== undefined && !part) return null;
  if (second !== undefined && at < 0) return null;
  const amount =
    second === undefined
      ? (part ?? total)
      : part
        ? part.split?.[at]
        : series[at];
  return amount
    ? {
        count: amount.count,
        amount: amount.amount,
        ...(part && { part }),
        ...(at >= 0 && { series: series[at] }),
      }
    : null;
}

/** What can be pressed in the drawing, part by part. */
export function marksOf(drawing: ChartDrawing): ChartMark[] {
  const { kind, parts, series, total } = drawing;
  if (kind === "number") return [total];
  return parts
    .filter((part) => !part.isAside && (kind !== "ring" || isInRing(part)))
    .flatMap((part): ChartMark[] => {
      if (!series) {
        const { count, amount } = part;
        // A line has a gap there.
        return kind === "line" && amount === null
          ? []
          : [{ count, amount, part }];
      }
      return (part.split ?? []).flatMap(({ count, amount }, at) =>
        count > 0 && amount !== null
          ? [{ count, amount, part, series: series[at]! }]
          : [],
      );
    });
}

/** A ring has no room for nothing and for less than that. */
export const isInRing = ({ amount }: ChartAmount) =>
  amount !== null && amount > 0;

/** Whether there is anything to draw. */
export const isEmpty = ({ kind, parts, total }: ChartDrawing) =>
  kind === "number"
    ? total.amount === null
    : !parts.some(({ count, amount }) => count > 0 && amount !== null);

/**
 * Whether the series stand on each other: only where they show how a part is made up. With several values an entry
 * is in several of them, and they come to more than the part.
 */
export function isStacked({ parts, series, summary }: ChartDrawing): boolean {
  if (!series || summary === "average") return false;
  return parts.every(({ amount, split = [] }) => {
    const amounts = split.map((one) => one.amount ?? 0);
    const sum = amounts.reduce((all, one) => all + one, 0);
    const isWhole =
      Math.abs(sum - (amount ?? 0)) <= 1e-9 * Math.max(1, Math.abs(sum));
    return isWhole && amounts.every((one) => one >= 0);
  });
}

/** Round numbers at equal distances around all amounts and 0. `isWhole`: only whole ones make sense. */
export function axisOf(amounts: number[], isWhole = false): number[] {
  const low = Math.min(0, ...amounts);
  const high = Math.max(0, ...amounts);
  if (low === high) return [0, 1];
  const span = high - low;
  const power = 10 ** Math.floor(Math.log10(span / 4));
  const step =
    ([1, 2, 2.5, 5, 10]
      .filter((one) => !isWhole || Number.isInteger(round(one * power)))
      .find((one) => span / (one * power) <= 4) ?? 10) * power;
  const first = Math.floor(round(low / step));
  const last = Math.ceil(round(high / step));
  return Array.from({ length: last - first + 1 }, (_, at) =>
    // Not -0.
    round((first + at) * step + 0),
  );
}
/** Without the noise of binary fractions. */
const round = (value: number) => Number(value.toPrecision(12));

/** Where an amount lies on the axis, in percent from its beginning. */
export const placeOn = (axis: number[]) => {
  const low = axis[0]!;
  const span = axis.at(-1)! - low;
  return (amount: number) => ((amount - low) / span) * 100;
};
