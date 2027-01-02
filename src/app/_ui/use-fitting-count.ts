import { useLayoutEffect, useRef, useState } from "react";
import { AREAS_SHOWN_COOKIE, remember } from "./device-prefs";

/** Whether the one at this place is shown when `count` of them are: the first ones, and always the current one. */
export const isShownAt = (at: number, count: number, current: number) =>
  current < count ? at < count : at < count - 1 || at === current;

/** How many of them have room in a row, beside the button for the rest as soon as one has not. */
export function fittingCount(
  widths: readonly number[],
  more: number,
  gap: number,
  room: number,
  current: number,
): number {
  for (let count = widths.length; count > 0; count--) {
    const shown = widths.filter((_, at) => isShownAt(at, count, current));
    const all = count < widths.length ? [...shown, more] : shown;
    const width = all.reduce((sum, one) => sum + one, 0);
    if (width + gap * (all.length - 1) <= room) return count;
  }
  return 0;
}

/**
 * Measures how many of `total` elements fit into the row at `ref`, whose last element is the button
 * for the rest. Hidden ones have to keep their width. The result is remembered on this device, so
 * that the server renders the same.
 */
export function useFittingCount(
  total: number,
  current: number,
  initial: number | null,
) {
  const ref = useRef<HTMLElement>(null);
  const [known, setKnown] = useState(initial);
  const count = Math.min(known ?? total, total);
  useLayoutEffect(() => {
    const row = ref.current!;
    const measure = () => {
      // In fractions: rounded ones add up to less than what is needed.
      const widths = [...row.children].map(
        (child) => child.getBoundingClientRect().width,
      );
      const room = row.getBoundingClientRect().width;
      // On a phone the row is not there.
      if (room === 0) return;
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const more = widths.pop()!;
      const fitting = fittingCount(widths, more, gap, room, current);
      const next = fitting < widths.length ? fitting : null;
      setKnown(next);
      remember(AREAS_SHOWN_COOKIE, next === null ? "" : String(next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const one of [row, ...row.children]) observer.observe(one);
    return () => observer.disconnect();
  }, [total, current]);
  return {
    ref,
    isShown: (at: number) => isShownAt(at, count, current),
    isComplete: count === total,
  };
}
