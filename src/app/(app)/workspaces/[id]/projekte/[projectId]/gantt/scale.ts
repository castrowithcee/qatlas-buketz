import { dateOfDay, dayNumber, weekday } from "@/lib/tasks/calendar-days";
import type { Bar } from "@/lib/tasks/schedule";

/**
 * Where the days of a Gantt chart lie. A day is a number as in calendar-days.ts, a position is
 * counted from the first day of the chart: in days, or with the width of a day in pixels.
 */

export const SCALES = ["days", "weeks", "months"] as const;
export type Scale = (typeof SCALES)[number];

/** From a cookie, whose value is not trustworthy. */
export const scaleOf = (stored: string | undefined): Scale =>
  SCALES.find((scale) => scale === stored) ?? "weeks";

/** The least width of a day, in CSS pixels at the default text size, and the days between labels. */
export const SCALE: Record<Scale, { width: number; step: number }> = {
  days: { width: 28, step: 1 },
  weeks: { width: 9, step: 7 },
  months: { width: 6, step: 14 },
};

/** How wide two fingers make a day, in the same pixels. */
export const DAY_WIDTHS = { min: 4, max: 44 };
/** The scale whose labels have room beside each other with days of that width. */
export const scaleFor = (width: number): Scale =>
  width >= 24 ? "days" : width >= SCALE.weeks.width ? "weeks" : "months";

/** The days a chart shows, from a Monday on. */
export type Range = { start: number; length: number };

/** How far the chart goes. What lies beyond stands at its edge, see fit. */
const LIMIT = { before: 5 * 365, after: 10 * 365 };
const ROOM = { before: 7, after: 28 };
/** Fills a wide screen also when the tasks lie close together. */
const MIN_LENGTH = 60 * 7;

export function rangeOf(bars: Bar[], today: number): Range {
  let first = today;
  let last = today;
  for (const { start, end } of bars) {
    first = Math.min(first, start, end);
    last = Math.max(last, start, end);
  }
  first = Math.max(first, today - LIMIT.before) - ROOM.before;
  last = Math.min(last, today + LIMIT.after) + ROOM.after;
  const start = first - weekday(first);
  return { start, length: Math.max(last + 1 - start, MIN_LENGTH) };
}

/** Part of the chart in days: `at` from its beginning, `length` of them. */
export type Span = { at: number; length: number };
export type Fitted = Span & {
  /** It goes on beyond that edge of the chart. */
  isCutBefore: boolean;
  isCutAfter: boolean;
};

/** The bar as far as the chart goes, at least one day at its edge. */
export function fit({ start, end }: Bar, range: Range): Fitted {
  const last = range.start + range.length - 1;
  const within = (day: number) => Math.min(last, Math.max(range.start, day));
  const from = within(Math.min(start, end));
  return {
    at: from - range.start,
    length: within(end) - from + 1,
    isCutBefore: Math.min(start, end) < range.start,
    isCutAfter: end > last,
  };
}

/** Where a day begins, in pixels. */
export const xOf = (range: Range, day: number, dayWidth: number) =>
  (day - range.start) * dayWidth;
/** The day at a position in pixels; its fraction says how far into the day. */
export const dayAt = (range: Range, x: number, dayWidth: number) =>
  range.start + x / dayWidth;

export type Label = Span & { text: string };

/**
 * The part of the chart that gets labels: whole steps around what is seen, so that scrolling a
 * little changes nothing.
 */
export function labelled(range: Range, from: number, to: number): Span {
  const step = 12 * 7;
  const at = Math.max(0, (Math.floor((from - range.start) / step) - 1) * step);
  const end = (Math.ceil((to - range.start) / step) + 1) * step;
  return { at, length: Math.max(0, Math.min(range.length, end) - at) };
}

/** The numbers of the days below the months. */
export function dayLabels(range: Range, scale: Scale, part: Span): Label[] {
  const { step } = SCALE[scale];
  const labels: Label[] = [];
  for (
    let at = Math.ceil(part.at / step) * step;
    at < part.at + part.length;
    at += step
  ) {
    const day = dateOfDay(range.start + at).slice(8);
    labels.push({ at, length: step, text: String(Number(day)) });
  }
  return labels;
}

const inUtc = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("de-DE", { ...options, timeZone: "UTC" });
const FULL = inUtc({ month: "long", year: "numeric" });
const LONG = inUtc({ month: "long" });
const SHORT = inUtc({ month: "short" });

/** The months, each as far as it lies in the chart and named as its width allows. */
export function monthLabels(range: Range, scale: Scale, part: Span): Label[] {
  const labels: Label[] = [];
  const end = range.start + range.length;
  let day = dayNumber(`${dateOfDay(range.start + part.at).slice(0, 7)}-01`);
  while (day < range.start + part.at + part.length) {
    const date = new Date(`${dateOfDay(day)}T00:00:00Z`);
    const next =
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 86_400_000;
    const from = Math.max(day, range.start);
    const length = Math.min(next, end) - from;
    const width = length * SCALE[scale].width;
    const format = width > 110 ? FULL : width > 70 ? LONG : SHORT;
    labels.push({
      at: from - range.start,
      length,
      text: width > 34 ? format.format(date) : "",
    });
    day = next;
  }
  return labels;
}
