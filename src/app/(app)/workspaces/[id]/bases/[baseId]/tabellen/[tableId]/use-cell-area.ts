import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { MAX_WRITTEN_ENTRIES } from "@/lib/bases/rules";
import { copyCell } from "./cell-text";
import type { EntryWindows } from "./entry-windows";
import { placesOn, type Lines } from "./lines";
import { useSource } from "./source";
import { writeTsv } from "./tsv";
import type { EntryField } from "./types";

/** Lines and columns from the first to the last, both included. */
export type Area = { top: number; bottom: number; left: number; right: number };
export type CellPlace = { line: number; column: number };

const MOST = MAX_WRITTEN_ENTRIES.toLocaleString("de-DE");

/** The cell of an entry that something stands in, by the number of its column. */
export function cellPlace(target: EventTarget | null): CellPlace | null {
  const cell =
    target instanceof Element ? target.closest<HTMLElement>("[data-at]") : null;
  const row = cell?.closest<HTMLElement>("[data-line]");
  // The sign that chooses the entry stands in the first cell and is none.
  return row && !(target as Element).closest("label")
    ? { line: Number(row.dataset.line), column: Number(cell!.dataset.at) }
    : null;
}

/** An area of cells, from one that stays to the active one. */
export const areaOf = (
  a: CellPlace | undefined,
  b: CellPlace | undefined,
): Area | null =>
  a && b
    ? {
        top: Math.min(a.line, b.line),
        bottom: Math.max(a.line, b.line),
        left: Math.min(a.column, b.column),
        right: Math.max(a.column, b.column),
      }
    : null;

/**
 * What the mouse and the clipboard do with the cells of a table: dragging or Shift marks an area,
 * which can be copied, and pasting begins at its first cell.
 */
export function useCellArea({
  isOff,
  region,
  lines,
  windows,
  cells,
  area,
  active,
  onMark,
  onPaste,
  onNote,
}: {
  /** A list has no cells. */
  isOff: boolean;
  region: RefObject<HTMLElement | null>;
  lines: Lines;
  windows: EntryWindows;
  cells: EntryField[];
  /** Null while none is marked. */
  area: Area | null;
  /** The cell with the focus. */
  active: CellPlace | undefined;
  /** Marks from one cell to another, by default from where the marked area begins. */
  onMark: (to: CellPlace, from?: CellPlace) => void;
  /** Undefined where nothing can be changed. */
  onPaste?: (text: string) => void;
  onNote: (text: string) => void;
}) {
  const { people } = useSource();
  /** Read out alone, the clipboard shows nothing by itself. */
  const [said, setSaid] = useState("");
  const pressed = useRef<{ from: CellPlace; isMarking: boolean } | null>(null);

  /** What the clipboard is about, null when it belongs to something else. */
  const mine = (): Area | null => {
    const focused = document.activeElement?.closest<HTMLElement>("[data-cell]");
    if (isOff || !focused?.closest("[data-line]")) return null;
    if (!region.current?.contains(focused)) return null;
    if (area) return area;
    // Marked text within one cell is copied as usual.
    if (!active || active.column < 0 || String(getSelection()) !== "") {
      return null;
    }
    return lines.at(active.line)?.kind === "entry"
      ? areaOf(active, active)
      : null;
  };

  const onClipboard = useEffectEvent((event: ClipboardEvent) => {
    const at = event.defaultPrevented ? null : mine();
    if (!at) return;
    // WebKit asks first whether there is anything to do without a selection or an input.
    if (event.type.startsWith("before")) return event.preventDefault();
    if (event.type === "paste") {
      const text = event.clipboardData?.getData("text/plain");
      if (!onPaste || !text) return;
      event.preventDefault();
      return onPaste(text);
    }
    const places = placesOn(lines, at.top, at.bottom, MAX_WRITTEN_ENTRIES + 1);
    if (places.length > MAX_WRITTEN_ENTRIES) {
      return onNote(
        `Es lassen sich höchstens ${MOST} Zeilen zugleich kopieren. Nichts wurde kopiert.`,
      );
    }
    const entries = places.flatMap(
      ({ section, offset }) => windows.entryAt(section, offset) ?? [],
    );
    if (entries.length < places.length) {
      return onNote(
        "Ein Teil der Zeilen wird noch geladen. Kopiere sie gleich noch einmal.",
      );
    }
    const fields = cells.slice(at.left, at.right + 1);
    event.preventDefault();
    event.clipboardData?.setData(
      "text/plain",
      writeTsv(
        entries.map((entry) =>
          fields.map((field) => copyCell(entry, field, people)),
        ),
      ),
    );
    const count = entries.length * fields.length;
    setSaid(count === 1 ? "1 Zelle kopiert." : `${count} Zellen kopiert.`);
  });
  useEffect(() => {
    // Not every browser tells the element with the focus.
    const listen = (event: Event) => onClipboard(event as ClipboardEvent);
    const types = ["beforecopy", "copy", "beforepaste", "paste"];
    for (const type of types) document.addEventListener(type, listen);
    return () => {
      for (const type of types) document.removeEventListener(type, listen);
    };
  }, []);

  const handlers = {
    /** Whether the press marks up to its cell instead of beginning anew. */
    press(event: PointerEvent): boolean {
      const at = cellPlace(event.target);
      const isMouse = event.pointerType === "mouse" && event.button === 0;
      pressed.current = null;
      if (isOff || !isMouse || !at) return false;
      const isMarking = event.shiftKey && active !== undefined;
      pressed.current = { from: at, isMarking };
      if (isMarking) onMark(at);
      return isMarking;
    },
    onPointerOver(event: PointerEvent) {
      const on = pressed.current;
      if (!on || (event.buttons & 1) === 0) return;
      const to = cellPlace(event.target);
      const isStart = to?.line === on.from.line && to.column === on.from.column;
      if (!to || (isStart && !on.isMarking)) return;
      if (!on.isMarking) getSelection()?.removeAllRanges();
      on.isMarking = true;
      onMark(to, on.from);
    },
    onMouseDown(event: MouseEvent) {
      // Otherwise Shift marks the text up to here.
      if (event.shiftKey && (event.target as Element).closest("[data-line]")) {
        event.preventDefault();
      }
    },
    onClickCapture(event: MouseEvent) {
      const isMarking = pressed.current?.isMarking;
      pressed.current = null;
      // A click that ends marking opens nothing. Those of the keys count nothing.
      if (!isMarking || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    },
    // A link in a cell would be dragged itself.
    onDragStart(event: MouseEvent) {
      if (cellPlace(event.target)) event.preventDefault();
    },
  };
  return { said, ...handlers };
}
