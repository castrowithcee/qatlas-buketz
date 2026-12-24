"use client";

import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

const cellsIn = (element: ParentNode | null) => [
  ...(element?.querySelectorAll<HTMLElement>("[data-cell]") ?? []),
];
const cellOf = (target: EventTarget) =>
  (target as Element).closest<HTMLElement>("[data-cell]");
/** A phone hides some columns. */
const isShown = (cell: HTMLElement) =>
  cell.checkVisibility?.({ visibilityProperty: true }) !== false;

/** The next cell in the direction of an arrow key. */
function neighbour(cell: HTMLElement, key: string): HTMLElement | undefined {
  const row = cell.closest("tr")!;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const cells = cellsIn(row).filter(isShown);
    return cells[cells.indexOf(cell) + (key === "ArrowLeft" ? -1 : 1)];
  }
  if (key !== "ArrowUp" && key !== "ArrowDown") return undefined;
  const rows = [...row.closest("table")!.rows].filter(
    (one) => cellsIn(one).length > 0,
  );
  const next = rows[rows.indexOf(row) + (key === "ArrowUp" ? -1 : 1)];
  return next && cellsIn(next)[cellsIn(row).indexOf(cell)];
}

/**
 * Arrow keys between the elements marked with `data-cell`, one in each cell of the table inside the
 * region; Tab goes through those that can be opened by itself. When a refresh takes the focused one
 * away, the focus goes to where it is now, or to what took its place. With `singleStop` all of them
 * are one stop for Tab, for tables with many rows.
 */
export function useCellKeys(
  region: RefObject<HTMLElement | null>,
  {
    singleStop = false,
    travel,
    instead,
  }: {
    singleStop?: boolean;
    /**
     * For a table that holds only the rows in sight: puts the cell that a key leads to into it and
     * returns its id, undefined for a key that leads nowhere. It is asked with Shift as well.
     */
    travel?: (cell: HTMLElement, event: KeyboardEvent) => string | undefined;
    /** The id of what such a table has now where the focused cell was. */
    instead?: () => string | undefined;
  } = {},
) {
  const active = useRef({ id: "", index: 0 });
  const inside = useRef(false);

  function find(cells: HTMLElement[]) {
    const { id, index } = active.current;
    const byId = (id?: string) =>
      cells.find((cell) => cell.dataset.cell === id);
    return (
      byId(id) ??
      (instead && byId(instead())) ??
      cells[Math.min(index, cells.length - 1)]
    );
  }

  function mark() {
    const cells = cellsIn(region.current);
    const current = find(cells);
    active.current = {
      id: current?.dataset.cell ?? "",
      index: current ? cells.indexOf(current) : 0,
    };
    if (singleStop) {
      for (const cell of cells) cell.tabIndex = cell === current ? 0 : -1;
    }
    return current;
  }

  // After every render, because a refresh can add, move and remove rows.
  useLayoutEffect(() => {
    const current = mark();
    if (inside.current && document.activeElement === document.body) {
      (current ?? region.current!).focus();
    }
  });

  function focus(id: string) {
    active.current.id = id;
    (mark() ?? region.current!).focus();
  }

  return {
    focus,
    /** To the next cell that can be opened, or the one before, from the cell with this id. */
    step(id: string, by: 1 | -1) {
      const cells = cellsIn(region.current).filter(
        (cell) =>
          isShown(cell) && (cell.tabIndex >= 0 || cell.dataset.cell === id),
      );
      const at = cells.findIndex((cell) => cell.dataset.cell === id);
      const next = at < 0 ? undefined : cells[at + by];
      focus(next?.dataset.cell ?? id);
    },
    region: {
      onFocus({ target }: FocusEvent) {
        const cell = cellOf(target);
        inside.current = cell !== null;
        if (!cell) return;
        active.current.id = cell.dataset.cell!;
        mark();
      },
      // React reports no blur for an element that it removes.
      onBlur() {
        inside.current = false;
      },
      onKeyDown(event: KeyboardEvent) {
        const { altKey, ctrlKey, metaKey, shiftKey } = event;
        const cell = cellOf(event.target);
        if (!cell || altKey || (shiftKey && !travel)) return;
        if (travel) {
          const id = travel(cell, event);
          if (id === undefined) return;
          event.preventDefault();
          focus(id);
          return;
        }
        if (ctrlKey || metaKey) return;
        const next = neighbour(cell, event.key);
        if (!next) return;
        event.preventDefault();
        next.focus();
      },
    },
  };
}
