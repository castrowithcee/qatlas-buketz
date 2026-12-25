import type { ChartDrawing, ChartPart, ChartSeries } from "./drawing";

/** For tests alone: a chart of a few numbers. */

export const seriesOf = (
  key: string,
  amount: number | null,
  color: ChartSeries["color"] = "blue",
): ChartSeries => ({ key, label: key, color, count: 1, amount });
export const partOf = (
  key: string,
  amount: number | null,
  more: Partial<ChartPart> = {},
): ChartPart => ({ ...seriesOf(key, amount), ...more });

export const drawingOf = (more: Partial<ChartDrawing> = {}): ChartDrawing => ({
  kind: "column",
  title: "Bestand je Art",
  groupLabel: "Art",
  amountLabel: "Bestand",
  summary: "sum",
  parts: [partOf("Rot", 1234.5), partOf("Weiß", 20)],
  total: { count: 2, amount: 1254.5 },
  format: (amount, isShort) =>
    isShort ? `~${Math.round(amount)}` : amount.toLocaleString("de-DE"),
  countText: (count) => `${count} Einträge`,
  ...more,
});
