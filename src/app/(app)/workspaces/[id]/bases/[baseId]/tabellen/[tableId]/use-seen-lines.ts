import { useEffect, useState, type RefObject } from "react";
import { FIRST_LINES } from "./lines";

/** Lines beyond the seen ones that are there already when scrolling goes on. */
const BESIDE = 10;
/** The range moves by this many at once, so that not every line renders anew. */
const STEP = 5;

/**
 * Which lines of a table or list are in sight, from the first up to but without the last. All lines
 * have the same height, `lines` holds all of them. It scrolls within `frame`, or with the page.
 */
export function useSeenLines(
  frame: RefObject<HTMLElement | null>,
  lines: RefObject<HTMLElement | null>,
  count: number,
) {
  const [seen, setSeen] = useState({ from: 0, to: FIRST_LINES });

  useEffect(() => {
    const [box, content] = [frame.current, lines.current];
    if (!box || !content || count === 0) return;
    let next = 0;
    function measure() {
      const area = box!.getBoundingClientRect();
      const all = content!.getBoundingClientRect();
      const height = all.height / count;
      // Nothing is laid out, such as in a hidden page.
      if (height === 0) return;
      const top = Math.max(area.top, 0) - all.top;
      const bottom = Math.min(area.bottom, window.innerHeight) - all.top;
      const from =
        Math.floor((Math.floor(top / height) - BESIDE) / STEP) * STEP;
      const to = Math.ceil((Math.ceil(bottom / height) + BESIDE) / STEP) * STEP;
      setSeen((now) =>
        now.from === from && now.to === to ? now : { from, to },
      );
    }
    const later = () => {
      cancelAnimationFrame(next);
      next = requestAnimationFrame(measure);
    };
    // It observes at once, and so measures first.
    const observer = new ResizeObserver(later);
    observer.observe(box);
    observer.observe(content);
    window.addEventListener("scroll", later, { capture: true, passive: true });
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(next);
      observer.disconnect();
      window.removeEventListener("scroll", later, true);
      window.removeEventListener("resize", later);
    };
  }, [frame, lines, count]);

  // Until it is measured again after the lines became fewer.
  const size = Math.max(0, seen.to - seen.from);
  const from = Math.max(0, Math.min(seen.from, count - size));
  return { from, to: Math.min(count, Math.max(seen.to, from + size)) };
}
