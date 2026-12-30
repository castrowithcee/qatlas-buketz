"use client";

import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { DropMark, useDrag, type Found } from "../drag";
import { Icon } from "../icons";
import { focusMenu, MenuPopover, type MenuItem } from "../menu";
import { moveBlocks } from "./block-commands";
import { blockMenu, type MenuEntry } from "./block-menu";
import { placeBetween, selectionAt } from "./block-places";
import { isItem, nodesOf, selectedBlocks } from "./block-range";
import { applyChange, canChange, type Change } from "./change";
import { EntryLabel } from "./entry-label";
import { openTool, setTool } from "./tool-state";
import { useEditorValue } from "./use-editor";

const BACK = "back";

/**
 * The menu of the selected blocks as the items of one level, with the way back to the one before. `onDone` is called
 * when something was chosen that is no further level, and makes its change. With `root` it is only the menu that is
 * reached over these entries.
 */
export function useBlockMenu(
  editor: Editor,
  onDone: (change?: Change) => void,
  root: string[] = [],
) {
  // Everything it offers depends on the page as it is.
  useEditorValue(editor, (state) => state);
  const [level, setLevel] = useState(0);
  const [path, setPath] = useState(root);
  const menu = blockMenu(editor.state, level);
  let { title, entries } = menu ?? { title: "Baustein", entries: [] };
  for (const id of path) {
    const entry = entries.find((it) => it.id === id);
    if (!entry?.entries) break;
    title = entry.label;
    entries = entry.entries();
  }
  const items: MenuItem[] = [
    ...(path.length > root.length || level > 0
      ? [{ id: BACK, label: "Zurück", icon: "back" as const, more: true }]
      : []),
    ...entries.map((entry) => ({
      id: entry.id,
      label: <EntryLabel entry={entry} />,
      text: entry.label,
      tile: entry.color !== undefined,
      icon: entry.icon,
      disabled: entry.disabled,
      checked: entry.checked,
      toggle: entry.toggle,
      separated: entry.separated,
      danger: entry.danger,
      info: entry.info,
      shortcut: entry.shortcut,
      more: entry.entries !== undefined || entry.level !== undefined,
    })),
  ];

  function select(id: string) {
    const entry: MenuEntry | undefined = entries.find((it) => it.id === id);
    if (id === BACK) {
      if (path.length > root.length) setPath(path.slice(0, -1));
      else setLevel(level - 1);
    } else if (entry?.level !== undefined) setLevel(entry.level);
    else if (entry?.entries) setPath([...path, id]);
    else onDone(entry?.change);
  }
  return { title, items, select };
}

/** Where the element of the selected blocks is in the window. */
function rectOfSelected(view: EditorView): DOMRect {
  const blocks = selectedBlocks(view.state);
  const dom = blocks && view.nodeDOM(blocks.start);
  return (dom instanceof HTMLElement ? dom : view.dom).getBoundingClientRect();
}

/** Beside the selected blocks, once it was asked for. */
export function BlockMenu({ editor }: { editor: Editor }) {
  const isOpen = useEditorValue(editor, (state) => openTool(state) === "block");
  return isOpen && <OpenBlockMenu editor={editor} />;
}

function OpenBlockMenu({ editor }: { editor: Editor }) {
  const { view } = editor;
  const popover = useRef<HTMLDivElement>(null);
  const { title, items, select } = useBlockMenu(editor, (change) => {
    if (change) applyChange(view, change);
    view.focus();
  });
  useEffect(() => {
    popover.current!.showPopover();
    // At once: as long as the text has the focus, the editor takes the Escape that closes the menu.
    focusMenu(popover.current!);
  }, []);
  return (
    <MenuPopover
      ref={popover}
      label={title}
      items={items}
      anchor={() => {
        const { left, top } = rectOfSelected(view);
        return { left, top, bottom: top + LINE };
      }}
      onSelect={({ id }) => select(id)}
      onClose={() => view.focus()}
      onToggle={(isOpen) => {
        // Not where what was chosen has opened the next tool.
        if (!isOpen && !view.isDestroyed && openTool(view.state) === "block") {
          setTool(view, null);
        }
      }}
    />
  );
}

/** Height of the first line, which the handle stands beside. */
const LINE = 28;
const HANDLE_WIDTH = 32;

/** Where the handle ends beside a block: further out where it would cover the icon of a callout around it. */
function besideIcons(block: HTMLElement, top: number): number {
  let { left } = block.getBoundingClientRect();
  let callout = block.closest("aside");
  for (; callout; callout = callout.parentElement!.closest("aside")) {
    const icon = callout.querySelector(':scope > [data-part="icon"]');
    // Without a tone it is hidden, and has no size.
    const box = icon?.getBoundingClientRect();
    if (
      box?.width &&
      left > box.left &&
      left - HANDLE_WIDTH < box.right &&
      top < box.bottom &&
      top + LINE > box.top
    ) {
      left = callout.getBoundingClientRect().left;
    }
  }
  return left;
}

/** Where the selected blocks would land when they are dropped here. */
function locateDrop(
  view: EditorView,
  x: number,
  y: number,
): Found<number> | null {
  const { state } = view;
  const own = selectedBlocks(state);
  if (!own) return null;
  const found = placeBetween(
    view,
    { x, y },
    (pos) =>
      canChange(state, (tr) => moveBlocks(tr, selectedBlocks(tr)!, pos)) ||
      pos === own.start ||
      pos === own.end,
    ({ start, end }) => start >= own.start && end <= own.end,
  );
  const isSame = found?.pos === own.start || found?.pos === own.end;
  return found && !isSame ? { drop: found.pos, mark: found.mark } : null;
}

/**
 * Beside the block below the mouse: a click opens its menu, and with it the block is dragged. There is no other way to
 * see it, so it may be smaller than what a finger needs. All it does is in the menu of the keyboard, too.
 */
export function BlockHandle({
  editor,
  area,
}: {
  editor: Editor;
  /** Around the editor. */
  area: RefObject<HTMLElement | null>;
}) {
  const { view } = editor;
  const handle = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(
    null,
  );
  /** Of the block that the handle stands beside. */
  const hovered = useRef<{ x: number; y: number }>(null);
  const { mark, start } = useDrag<number>(area, (drop) => {
    applyChange(view, (tr) => {
      const blocks = selectedBlocks(tr);
      return blocks !== null && moveBlocks(tr, blocks, drop);
    });
    setPlace(null);
  });

  useEffect(() => {
    const host = area.current!;
    let frame = 0;
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons !== 0) return;
      if (handle.current?.contains(event.target as Element)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { clientX: x, clientY: y } = event;
        if (view.isDestroyed || !view.editable) return setPlace(null);
        const selection = selectionAt(view, x, y);
        const blocks =
          selection && selectedBlocks({ doc: view.state.doc, selection });
        const dom = blocks && view.nodeDOM(blocks.start);
        if (!(dom instanceof HTMLElement)) return setPlace(null);
        const rect = dom.getBoundingClientRect();
        // The bullet of an item stands outside of it.
        const own = isItem(nodesOf(blocks!)[0]!) ? dom.parentElement! : dom;
        // Beside a table stands the handle of its first row.
        const top =
          rect.top - (nodesOf(blocks!)[0]!.type.name === "table" ? LINE : 0);
        const origin = host.getBoundingClientRect();
        hovered.current = { x: Math.max(x, rect.left + 2), y };
        setPlace({
          left: besideIcons(own, top) - origin.left,
          top: top - origin.top,
        });
      });
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      setPlace(null);
    };
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", leave);
    // The blocks move away from it while somebody writes.
    view.dom.addEventListener("keydown", leave);
    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      view.dom.removeEventListener("keydown", leave);
    };
  }, [area, view]);

  /** Several selected blocks stay selected when the handle is beside one of them, but not a block that is only around it. */
  function press(event: PointerEvent) {
    const at = hovered.current;
    const selection = at && selectionAt(view, at.x, at.y);
    if (!selection) return;
    const { state } = view;
    const blocks = selectedBlocks({ doc: state.doc, selection });
    const own = selectedBlocks(state);
    const { from, to } = state.selection;
    const isSelected =
      blocks &&
      own &&
      blocks.start >= own.start &&
      blocks.end <= own.end &&
      from < blocks.end &&
      to > blocks.start;
    if (!isSelected) view.dispatch(state.tr.setSelection(selection));
    start(event, (x, y) => locateDrop(view, x, y));
  }

  return (
    <>
      {place && (
        <button
          ref={handle}
          type="button"
          data-block-handle
          // The keyboard has its own way to the menu.
          tabIndex={-1}
          aria-label="Baustein verschieben oder ändern"
          data-tip="Ziehen zum Verschieben, Klicken für das Menü"
          aria-description="Ziehen zum Verschieben, Klicken für das Menü"
          onPointerDown={press}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setTool(view, "block")}
          className="text-muted hover:text-fg hover:bg-active rounded-control absolute z-10 flex h-7 min-h-0 w-8 min-w-0 -translate-x-full cursor-grab touch-none items-center justify-center"
          style={place}
        >
          <Icon name="drag" />
        </button>
      )}
      <DropMark mark={mark} />
    </>
  );
}
