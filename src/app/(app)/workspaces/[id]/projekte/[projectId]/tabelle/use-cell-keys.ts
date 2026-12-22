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
 * region. All of them are a single stop for Tab. When a refresh takes the focused one away, the
 * focus goes to where it is now, or to what took its place.
 */
export function useCellKeys(region: RefObject<HTMLElement | null>) {
  const active = useRef({ id: "", index: 0 });
  const inside = useRef(false);

  function find(cells: HTMLElement[]) {
    const { id, index } = active.current;
    return (
      cells.find((cell) => cell.dataset.cell === id) ??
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
    for (const cell of cells) cell.tabIndex = cell === current ? 0 : -1;
    return current;
  }

  // After every render, because a refresh can add, move and remove rows.
  useLayoutEffect(() => {
    const current = mark();
    if (inside.current && document.activeElement === document.body) {
      (current ?? region.current!).focus();
    }
  });

  return {
    focus(id: string) {
      active.current.id = id;
      (mark() ?? region.current!).focus();
    },
    region: {
      onFocus({ target }: FocusEvent) {
        inside.current = true;
        const cell = cellOf(target);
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
        if (!cell || altKey || ctrlKey || metaKey || shiftKey) return;
        const next = neighbour(cell, event.key);
        if (!next) return;
        event.preventDefault();
        next.focus();
      },
    },
  };
}
