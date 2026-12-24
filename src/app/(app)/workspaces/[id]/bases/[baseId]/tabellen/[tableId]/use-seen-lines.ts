import { useEffect, useMemo, useState, type RefObject } from "react";
import { cardGrid, type CardGrid } from "./card-grid";
import { FIRST_LINES, type Lines } from "./lines";

/** Lines beyond the seen ones that are there already when scrolling goes on. */
const BESIDE = 10;
/** The same for rows of cards. */
const BESIDE_ROWS = 2;
/** How far beside the window something still counts as in sight, in pixels. */
const ASIDE = 320;
/** The range moves by this many at once, so that not every line renders anew. */
const STEP = 5;
/** Of cards, until it is measured. */
const FIRST_COLUMNS = 5;

/** Which lines stand between two heights, whole rows of them. Both kinds of rows are measured where they are. */
function seenCards(
  { total, lineAt, rowOf }: CardGrid,
  content: HTMLElement,
  height: number,
  top: number,
  bottom: number,
) {
  const heightOf = (row: string) =>
    content.querySelector(row)?.getBoundingClientRect().height;
  // One of them can be out of sight, then the other one tells.
  const card = heightOf("[data-card]");
  const heading =
    card === undefined
      ? (heightOf("[data-line]") ?? 0)
      : (height - card * total.cards) / (total.headings || 1);
  const heights = {
    heading,
    card: card ?? (height - heading * total.headings) / (total.cards || 1),
  };
  const beside = BESIDE_ROWS * heights.card;
  return {
    from: lineAt(top - beside, heights),
    to: rowOf(lineAt(bottom + beside, heights)).to,
  };
}

/**
 * Which lines of a table or list are in sight, from the first up to but without the last, and with
 * `isCards` how they stand side by side. All lines have the same height, `body` holds all of them. It
 * scrolls within `frame`, or with the page.
 */
export function useSeenLines(
  frame: RefObject<HTMLElement | null>,
  body: RefObject<HTMLElement | null>,
  lines: Lines,
  isCards: boolean,
  /** How many of them are there until it is measured. */
  first = FIRST_LINES,
) {
  const { count } = lines;
  const [seen, setSeen] = useState({
    from: 0,
    to: first,
    columns: FIRST_COLUMNS,
  });
  const { columns } = seen;
  const grid = useMemo(
    () => (isCards ? cardGrid(lines, columns) : null),
    [isCards, lines, columns],
  );

  useEffect(() => {
    const [box, content] = [frame.current, body.current];
    if (!box || !content || count === 0) return;
    let next = 0;
    const show = (next: Partial<typeof seen>) =>
      setSeen((now) => {
        const all = { ...now, ...next };
        return now.from === all.from &&
          now.to === all.to &&
          now.columns === all.columns
          ? now
          : all;
      });
    function measure() {
      const area = box!.getBoundingClientRect();
      const all = content!.getBoundingClientRect();
      const height = all.height / count;
      // Nothing is laid out, such as in a hidden page.
      if (height === 0) return;
      // Such as a column of a board that one first has to scroll to.
      if (area.right < -ASIDE || area.left > window.innerWidth + ASIDE) {
        return show({ from: 0, to: 0 });
      }
      const top = Math.max(area.top, 0) - all.top;
      const bottom = Math.min(area.bottom, window.innerHeight) - all.top;
      if (grid) {
        const { gridTemplateColumns } = getComputedStyle(content!);
        const columns = gridTemplateColumns.split(" ").length;
        // The room of all others is wrong until it knows, and it measures again after that.
        if (columns !== grid.columns) return show({ columns });
        return show(seenCards(grid, content!, all.height, top, bottom));
      }
      const from =
        Math.floor((Math.floor(top / height) - BESIDE) / STEP) * STEP;
      const to = Math.ceil((Math.ceil(bottom / height) + BESIDE) / STEP) * STEP;
      show({ from, to });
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
  }, [frame, body, count, grid]);

  // Until it is measured again after the lines became fewer.
  const size = Math.max(0, seen.to - seen.from);
  const from = Math.max(0, Math.min(seen.from, count - size));
  const to = Math.min(count, Math.max(seen.to, from + size));
  return grid && to > from
    ? { grid, from: grid.rowOf(from).from, to: grid.rowOf(to - 1).to }
    : { grid, from, to };
}
