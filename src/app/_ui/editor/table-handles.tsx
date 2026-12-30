"use client";

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  dropIndex,
  DropMark,
  swallowClick,
  useDrag,
  type Found,
  type Mark,
} from "../drag";
import { Icon } from "../icons";
import { MenuPopover } from "../menu";
import { takeTouch } from "../touch";
import { useBlockMenu } from "./block-handle";
import { applyChange } from "./change";
import {
  appendLines,
  cellStart,
  firstFree,
  heldNotice,
  moveLineTo,
  tableAt,
  type Part,
} from "./table-commands";
import { showGrowth } from "./table-growth";
import { useToolbar } from "./toolbar";
import { useEditorValue } from "./use-editor";

const CELL = '[data-type="tableCell"], [data-type="tableHeader"]';
/** How far beside a table the mouse still belongs to it. */
const NEAR = 34;
/** The most that one drag adds. */
const MOST = { row: 50, column: 10 };
/** Travel for one more column. For a row it is the height of one. */
const COLUMN_STEP = 60;
const WORDS = {
  row: ["Zeile", "Zeilen"],
  column: ["Spalte", "Spalten"],
} as const;
const PARTS = ["row", "column"] as const;
const ROOTS = { row: ["row"], column: ["column"] };

type Drop = { part: Part } & ({ count: number } | { to: number });

/** How many rows or columns a drag over this way adds. Back at its start there is none. */
export const countFor = (travel: number, step: number, most: number) =>
  Math.min(most, Math.max(0, Math.round(travel / step + 0.3)));

/**
 * Where a row or column dropped at this point would stand, and the edge that shows it. Those before `first` keep
 * their place. Null: it stays where it is.
 */
export function landing(
  lines: { start: number; end: number }[],
  from: number,
  first: number,
  at: number,
): { to: number; edge: number } | null {
  if (from < first) return null;
  const middles = lines
    .filter((_, index) => index !== from)
    .map(({ start, end }) => (start + end) / 2);
  const to = Math.max(first, dropIndex(middles, at));
  if (to === from) return null;
  return { to, edge: to < from ? lines[to]!.start : lines[to]!.end };
}

/** The elements of a table, without what a drag only shows. */
function elementsOf(scroller: HTMLElement) {
  const table = scroller.querySelector("table")!;
  const rows = [...table.rows].filter((it) => it.dataset.growth === undefined);
  const box = scroller.getBoundingClientRect();
  const { right } = table.getBoundingClientRect();
  return { table, rows, box, right: Math.min(box.right, right) };
}

/**
 * Beside the cell below the mouse, or on a touch screen the one with the cursor: handles for its row and column, which
 * open a menu or are dragged, and a plus at the ends of the table. All that dragging does is in the menus, too, and
 * Alt+F10 leads to them.
 */
export function TableHandles({
  editor,
  area,
  isTouch,
  onNotice,
}: {
  editor: Editor;
  /** Around the editor. */
  area: RefObject<HTMLElement | null>;
  isTouch: boolean;
  /** Tells the author why something is not possible. */
  onNotice: (message: string) => void;
}) {
  const { view } = editor;
  const { box, hasFocus, handlers } = useToolbar(editor);
  /** The cell at a place of this document, or the one with the cursor. */
  const [shown, setShown] = useState<{ at: number; doc: Node } | "cursor">();
  const [open, setOpen] = useState<Part | null>(null);
  const isActive = isTouch ? hasFocus || open !== null : shown !== undefined;
  const state = useEditorValue(editor, (it) => (isActive ? it : null));
  const scroller = useRef<HTMLElement>(null);
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});

  const cell =
    !state || (isTouch && open === null && !state.selection.empty)
      ? null
      : isTouch || shown === "cursor"
        ? tableAt(state)
        : shown?.doc === state.doc
          ? tableAt({
              doc: state.doc,
              selection: TextSelection.create(state.doc, shown.at),
            })
          : null;

  // The menu goes with the handles, and then nothing tells that it is closed.
  if (!cell && open !== null) setOpen(null);

  function drop(dropped: Drop) {
    const { part } = dropped;
    showGrowth(view, null);
    // Somebody may have come in on the way.
    const held = "to" in dropped && heldNotice(view.state, part);
    if (held) onNotice(held);
    applyChange(
      view,
      "count" in dropped
        ? appendLines(part, dropped.count)
        : moveLineTo(part, dropped.to),
    );
    view.focus();
  }
  const rowDrag = useDrag<Drop>(area, drop);
  // Sideways the table scrolls, and the page stays where it is.
  const wideDrag = useDrag<Drop>(scroller, drop, false, {
    covered: () => 0,
    isUpright: () => false,
  });

  // Given up or put back: nothing of it stays.
  const isGrowing = wideDrag.mark !== null;
  useEffect(() => {
    if (!isGrowing) return;
    return () => {
      if (!view.isDestroyed) showGrowth(view, null);
    };
  }, [view, isGrowing]);

  useEffect(() => {
    if (isTouch) return;
    const move = ({
      target,
      pointerType,
      buttons,
      clientX: x,
      clientY: y,
    }: globalThis.PointerEvent) => {
      if (pointerType !== "mouse" || buttons !== 0 || open !== null) return;
      if (!(target instanceof Element) || box.current?.contains(target)) return;
      const element = view.dom.contains(target) && target.closest(CELL);
      if (element) {
        const at = view.posAtDOM(element, 0);
        const { doc } = view.state;
        setShown((now) =>
          typeof now === "object" && now.at === at && now.doc === doc
            ? now
            : { at, doc },
        );
        return;
      }
      const near = scroller.current?.getBoundingClientRect();
      const isNear =
        near &&
        x > near.left - NEAR &&
        x < near.right + NEAR &&
        y > near.top - NEAR &&
        y < near.bottom + NEAR;
      if (!isNear) setShown(undefined);
    };
    const key = ({ key, altKey }: KeyboardEvent) => {
      if (key !== "F10" || !altKey) return setShown(undefined);
      // At once: another bar that is there takes the focus after it.
      if (tableAt(view.state)) flushSync(() => setShown("cursor"));
    };
    const { dom } = view;
    window.addEventListener("pointermove", move);
    dom.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      dom.removeEventListener("keydown", key);
    };
  }, [view, box, isTouch, open]);

  const place = () => {
    const host = area.current;
    const element = cell && view.nodeDOM(cell.pos);
    if (!host || !(element instanceof HTMLElement)) return;
    scroller.current = element;
    const { table, rows, box: seen, right } = elementsOf(element);
    const row = rows[cell!.row]?.getBoundingClientRect();
    const column = rows[0]?.cells[cell!.column]?.getBoundingClientRect();
    if (!row || !column) return;
    const { top, height } = table.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    const put = (name: string, left: number, top: number) => {
      const { style } = buttons.current[name]!;
      style.left = `${left - origin.left}px`;
      style.top = `${top - origin.top}px`;
      return style;
    };
    const [rowHandle, columnHandle] = PARTS.map(
      (part) => buttons.current[part]!,
    );
    const size = rowHandle!.offsetHeight;
    put(
      "row",
      seen.left - (isTouch ? 16 : 24),
      (row.top + row.bottom - size) / 2,
    );
    const start = Math.max(column.left, seen.left);
    const end = Math.min(column.right, right);
    const middle = (start + end - columnHandle!.offsetWidth) / 2;
    const last = right - 28 - columnHandle!.offsetWidth;
    put(
      "column",
      isTouch ? Math.min(middle, last) : middle,
      top - (isTouch ? 36 : 22),
      // Its column is scrolled out of sight.
    ).visibility = end - start < 28 ? "hidden" : "";
    put("add-row", seen.left, seen.bottom + (isTouch ? 2 : 4)).width =
      `${right - seen.left}px`;
    if (isTouch) put("add-column", right - 28, top - 36).height = "";
    else put("add-column", right + 4, top).height = `${height}px`;
  };
  useLayoutEffect(() => {
    if (!cell) return;
    place();
    const { dom } = view;
    window.addEventListener("resize", place);
    dom.addEventListener("scroll", place, true);
    const resized = new ResizeObserver(place);
    resized.observe(dom);
    return () => {
      window.removeEventListener("resize", place);
      dom.removeEventListener("scroll", place, true);
      resized.disconnect();
    };
  });

  /** What is done works on the cell with the cursor. */
  function goToCell() {
    if (!cell) return;
    const { doc, tr } = view.state;
    const now = tableAt(view.state);
    const isThere =
      now?.pos === cell.pos &&
      now.row === cell.row &&
      now.column === cell.column;
    if (!isThere) {
      const at = cellStart(doc, cell.pos, cell.row, cell.column);
      view.dispatch(tr.setSelection(TextSelection.create(doc, at)));
    }
    setShown("cursor");
  }

  function locateGrowth(part: Part, travel: number): Found<Drop> | null {
    const now = tableAt(view.state);
    if (!now) return null;
    const { table, rows, box, right } = elementsOf(scroller.current!);
    const step =
      part === "row"
        ? Math.min(...rows.map((it) => it.offsetHeight))
        : COLUMN_STEP;
    const count = countFor(travel, step, MOST[part]);
    showGrowth(view, count > 0 ? { pos: now.pos, part, count } : null);
    if (count === 0) return null;
    const added = table.querySelectorAll("[data-growth]");
    const first = added[0]!.getBoundingClientRect();
    const end = added[added.length - 1]!.getBoundingClientRect();
    const left = Math.min(Math.max(first.left, box.left), box.right - 8);
    const mark: Mark = {
      left,
      top: first.top,
      width: Math.max(right, Math.min(end.right, box.right)) - left,
      height: end.bottom - first.top,
      label: `${count} ${WORDS[part][count === 1 ? 0 : 1]}`,
    };
    return { drop: { part, count }, mark };
  }

  function locateMove(part: Part, x: number, y: number): Found<Drop> | null {
    const now = tableAt(view.state);
    if (!now) return null;
    const { table, rows, box, right } = elementsOf(scroller.current!);
    const isRow = part === "row";
    const lines = (isRow ? rows : [...rows[0]!.cells]).map((it) => {
      const { top, bottom, left, right } = it.getBoundingClientRect();
      return isRow ? { start: top, end: bottom } : { start: left, end: right };
    });
    const first = firstFree(now.table, part);
    const found = landing(lines, now[part], first, isRow ? y : x);
    if (!found) return null;
    const { to, edge } = found;
    const { top, height } = table.getBoundingClientRect();
    return {
      drop: { part, to },
      mark: isRow
        ? { left: box.left, top: edge, width: right - box.left }
        : {
            left: Math.min(Math.max(edge, box.left), right),
            top,
            width: 0,
            height,
          },
    };
  }

  function press(event: PointerEvent, part: Part, isGrowth: boolean) {
    if (event.button !== 0 || !event.isPrimary) return;
    goToCell();
    const from = part === "row" ? event.clientY : event.clientX;
    let isUnderway = false;
    let isHeld = false;
    const { start } = part === "row" && !isGrowth ? rowDrag : wideDrag;
    start(event, (x, y) => {
      if (!isUnderway) {
        isUnderway = true;
        // It may end on the button that it began on.
        swallowClick();
        takeTouch();
      }
      if (isGrowth) return locateGrowth(part, (part === "row" ? y : x) - from);
      const held = heldNotice(view.state, part);
      // Once for each time that somebody comes in.
      if (held && !isHeld) onNotice(held);
      isHeld = held !== null;
      return held ? null : locateMove(part, x, y);
    });
  }

  const look =
    "border-line bg-surface text-muted group-hover:border-accent group-hover:bg-accent-soft group-hover:text-accent group-active:border-accent group-active:bg-accent-soft group-active:text-accent group-aria-expanded:border-accent group-aria-expanded:bg-accent-soft group-aria-expanded:text-accent flex items-center justify-center rounded-control border";
  const target =
    "group absolute z-10 flex min-h-0 min-w-0 touch-none select-none";
  const ref = (name: string) => (element: HTMLButtonElement | null) => {
    buttons.current[name] = element;
  };

  return (
    <>
      {cell && (
        <div
          ref={box}
          role="toolbar"
          aria-label="Tabelle bearbeiten"
          {...handlers}
          onBlur={(event) => {
            handlers.onBlur(event);
            const to = event.relatedTarget;
            // With an open menu it is the window that has lost the focus.
            if (open === null && !box.current?.contains(to)) {
              setShown(undefined);
            }
          }}
        >
          {PARTS.map((part) => (
            <button
              key={part}
              ref={ref(part)}
              type="button"
              // Alt+F10 leads here, and the arrows go on.
              tabIndex={-1}
              aria-label={`${WORDS[part][0]} verschieben oder ändern`}
              data-tip="Ziehen zum Verschieben, Klicken für das Menü"
              aria-description="Ziehen zum Verschieben, Klicken für das Menü"
              aria-haspopup="menu"
              aria-expanded={open === part}
              onPointerDown={(event) => press(event, part, false)}
              onClick={() => {
                goToCell();
                setOpen(part);
              }}
              className={`${target} cursor-grab ${
                isTouch
                  ? `h-target w-target ${part === "row" ? "items-center pl-px" : "items-end justify-center"}`
                  : part === "row"
                    ? "h-6.5 w-5"
                    : "h-4.5 w-7"
              }`}
            >
              <span
                className={`${look} ${
                  !isTouch
                    ? "size-full"
                    : part === "row"
                      ? "h-6.5 w-3.5"
                      : "h-4.5 w-7"
                }`}
              >
                <Icon
                  name="drag"
                  className={`size-3.5 ${part === "column" ? "rotate-90" : ""}`}
                />
              </span>
            </button>
          ))}
          {PARTS.map((part) => (
            <button
              key={`add-${part}`}
              ref={ref(`add-${part}`)}
              type="button"
              tabIndex={-1}
              aria-label={`${WORDS[part][0]} hinzufügen`}
              data-tip={`${WORDS[part][0]} hinzufügen, zum Hinzufügen mehrerer ziehen`}
              aria-description={`${WORDS[part][0]} hinzufügen, zum Hinzufügen mehrerer ziehen`}
              onPointerDown={(event) => press(event, part, true)}
              onClick={() => {
                goToCell();
                applyChange(view, appendLines(part, 1));
                view.focus();
              }}
              className={`${target} ${
                part === "row"
                  ? `cursor-ns-resize items-start ${isTouch ? "h-target" : "h-4.5"}`
                  : `cursor-ew-resize ${isTouch ? "h-target w-target items-end" : "w-4.5"}`
              }`}
            >
              <span
                className={`${look} border-dashed ${
                  !isTouch
                    ? "size-full"
                    : part === "row"
                      ? "h-7 w-full"
                      : "h-4.5 w-7"
                }`}
              >
                <Icon name="plus" className="size-3.5" />
              </span>
            </button>
          ))}
          {open && (
            <LineMenu
              key={open}
              editor={editor}
              part={open}
              anchor={() => buttons.current[open]!.getBoundingClientRect()}
              onClosed={() => setOpen(null)}
            />
          )}
        </div>
      )}
      <DropMark mark={rowDrag.mark ?? wideDrag.mark} />
    </>
  );
}

/** What the menu of the block offers for the row or column with the cursor. */
function LineMenu({
  editor,
  part,
  anchor,
  onClosed,
}: {
  editor: Editor;
  part: Part;
  anchor: () => DOMRect;
  onClosed: () => void;
}) {
  const { view } = editor;
  const popover = useRef<HTMLDivElement>(null);
  const { title, items, select } = useBlockMenu(
    editor,
    (change) => {
      if (change) applyChange(view, change);
      view.focus();
    },
    ROOTS[part],
  );
  useEffect(() => {
    popover.current!.showPopover();
    // Not the one that is checked: whether there is a header is not what most come for.
    popover
      .current!.querySelector<HTMLElement>("button:not(:disabled)")
      ?.focus();
  }, []);
  return (
    <MenuPopover
      ref={popover}
      label={title}
      items={items}
      anchor={anchor}
      onSelect={({ id }) => select(id)}
      onClose={() => view.focus()}
      onToggle={(isOpen) => {
        if (!isOpen) onClosed();
      }}
    />
  );
}
