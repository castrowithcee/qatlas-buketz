import type { Lines } from "./lines";

/**
 * Lines as cards side by side, below the heading of their group. All rows of cards have the same height, and
 * so have all headings, so that the place of each follows from its number alone.
 */

/** How many rows of each kind. */
export type Rows = { headings: number; cards: number };
/** Of one row of each kind. */
export type Heights = { heading: number; card: number };

type Part = {
  /** Its first line. */
  start: number;
  /** Its first card, behind the heading if it has one. */
  first: number;
  /** Behind its last line. */
  end: number;
  above: Rows;
};

const NOTHING: Rows = { headings: 0, cards: 0 };
const heightOf = ({ headings, cards }: Rows, { heading, card }: Heights) =>
  headings * heading + cards * card;

export type CardGrid = ReturnType<typeof cardGrid>;

export function cardGrid(lines: Lines, columns: number) {
  const { count } = lines;
  const parts: Part[] = [];
  let total = NOTHING;
  for (const { section, start, size } of lines.parts) {
    const headings = section.group ? 1 : 0;
    const first = start + headings;
    parts.push({ start, first, end: first + size, above: total });
    total = {
      headings: total.headings + headings,
      cards: total.cards + Math.ceil(size / columns),
    };
  }
  /** The last section that does not begin behind a place. */
  function partAt(isBehind: (part: Part) => boolean): Part {
    let low = 0;
    let high = parts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (isBehind(parts[middle]!)) high = middle - 1;
      else low = middle;
    }
    return parts[low]!;
  }
  const partOf = (line: number) => partAt(({ start }) => start > line);

  /** The lines of the row that this one stands in, from the first up to but without the last. */
  function rowOf(line: number): { from: number; to: number } {
    const { first, end } = partOf(line);
    if (line < first) return { from: line, to: line + 1 };
    const from = line - ((line - first) % columns);
    return { from, to: Math.min(end, from + columns) };
  }
  /** The rows above that of a line, or with `isWith` down to it. */
  function rowsTo(line: number, isWith: boolean): Rows {
    if (line < 0) return NOTHING;
    if (line >= count) return total;
    const { start, first, above } = partOf(line);
    const own = isWith ? 1 : 0;
    return line < first
      ? { ...above, headings: above.headings + own }
      : {
          headings: above.headings + first - start,
          cards: above.cards + Math.floor((line - first) / columns) + own,
        };
  }

  function step(line: number, key: string): number {
    const { start, first, end } = partOf(line);
    const row = rowOf(line);
    switch (key) {
      case "ArrowLeft":
        return line - 1;
      case "ArrowRight":
        return line + 1;
      case "Home":
        return row.from;
      case "End":
        return row.to - 1;
      case "ArrowUp":
        if (line >= first + columns) return line - columns;
        // A group begins with its heading.
        if (line > start && first > start && line >= first) return start;
        return line === start && line > 0 ? rowOf(line - 1).from : line;
      case "ArrowDown":
        if (line < first || row.to === end) {
          return row.to < count ? row.to : line;
        }
        // The last row can be shorter.
        return Math.min(line + columns, end - 1);
    }
    return line;
  }

  return {
    columns,
    total,
    rowOf,
    /** The rows between those of two lines, -1 and the number of lines for both ends. */
    between(before: number, next: number): Rows {
      const until = rowsTo(next, false);
      const from = rowsTo(before, true);
      return {
        headings: Math.max(0, until.headings - from.headings),
        cards: Math.max(0, until.cards - from.cards),
      };
    },
    /** The first line of the row at this distance from the top. */
    lineAt(y: number, heights: Heights): number {
      const { start, first, end, above } = partAt(
        (part) => heightOf(part.above, heights) > y,
      );
      const within =
        y - heightOf(above, heights) - (first - start) * heights.heading;
      if (within < 0 || end === first) return start;
      const row = Math.floor(within / (heights.card || 1));
      return Math.min(first + row * columns, rowOf(end - 1).from);
    },
    /** Where a key leads. `rows`: how many of them are in sight. */
    step(line: number, key: string, rows: number): number {
      const isPage = key === "PageUp" || key === "PageDown";
      const arrow = key === "PageUp" ? "ArrowUp" : "ArrowDown";
      let to = line;
      for (let n = isPage ? rows : 1; n > 0; n--) {
        to = step(to, isPage ? arrow : key);
      }
      return Math.min(Math.max(to, 0), count - 1);
    },
  };
}
