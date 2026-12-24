"use client";

import { isMacOS, type Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { useLayoutEffect, useRef } from "react";
import { Button } from "../button";
import type { IconName } from "../icons";
import { seenArea } from "../place-box";
import { moveBlock } from "./block-commands";
import { applyChange, canChange } from "./change";
import { hasSelection, SelectionControls } from "./format-bar";
import { canHaveMarks } from "./marks";
import { setCover } from "./seen-part";
import { openTool, setTool, type Tool } from "./tool-state";
import { useToolbar } from "./toolbar";
import { TouchSheets } from "./touch-sheets";
import { canRedo, canUndo } from "./undo";
import { useEditorValue } from "./use-editor";

/** Where the bar takes the place of what stands beside the text. Its width is the one below `md`. */
export const TOUCH = "(max-width: 47.99rem), (pointer: coarse)";

/** What is lost of the window when an on-screen keyboard opens, and not when the bars of the browser do. */
const KEYBOARD_HEIGHT = 150;

type BarTool = {
  label: string;
  icon: IconName;
  canUse?: (state: EditorState) => boolean;
  keys?: string;
} & ({ opens: Exclude<Tool, null> } | { run: (editor: Editor) => void });

const move = (by: -1 | 1) => ({
  canUse: (state: EditorState) => canChange(state, moveBlock(by)),
  run: ({ view }: Editor) => void applyChange(view, moveBlock(by)),
});

const TOOLS: BarTool[] = [
  { label: "Einfügen", icon: "plus", opens: "insert" },
  { label: "Format", icon: "text", opens: "format", canUse: canHaveMarks },
  {
    label: "Rückgängig",
    icon: "undo",
    canUse: canUndo,
    run: ({ commands }) => void commands.undo(),
    keys: "Z",
  },
  {
    label: "Wiederholen",
    icon: "redo",
    canUse: canRedo,
    run: ({ commands }) => void commands.redo(),
    keys: "Shift+Z",
  },
  { label: "Nach oben verschieben", icon: "up", ...move(-1) },
  { label: "Nach unten verschieben", icon: "down", ...move(1) },
  { label: "Baustein", icon: "actions", opens: "block" },
];

/**
 * At the lower edge of what is seen, right above an on-screen keyboard, as long as somebody writes. What needs more
 * room opens as a sheet from below.
 */
export function TouchBar({
  editor,
  label = "Seite bearbeiten",
  isLast = true,
  onNotice,
}: {
  editor: Editor;
  label?: string;
  /** Nothing comes below the text. Otherwise what does would jump with the bar, and a tap on it would miss. */
  isLast?: boolean;
  onNotice: (message: string) => void;
}) {
  const { box, hasFocus, handlers } = useToolbar(editor);
  const holder = useRef<HTMLDivElement>(null);
  const isOpen = useEditorValue(editor, (state) => openTool(state) !== null);
  // It stands here instead of beside the text. An open sheet has it already.
  const isMarking = useEditorValue(
    editor,
    (state) => openTool(state) === null && hasSelection(state),
  );
  const usable = useEditorValue(editor, (state) =>
    TOOLS.map(({ canUse }) => (!canUse || canUse(state) ? "1" : "0")).join(""),
  );
  const isShown = hasFocus || isOpen;

  useLayoutEffect(() => {
    if (!isShown) return;
    let before = seenArea().height;
    const showCursor = () => {
      const { state, view } = editor;
      if (view.hasFocus()) view.dispatch(state.tr.scrollIntoView());
    };
    const place = () => {
      const seen = seenArea();
      const edge = seen.top + seen.height;
      // A dialog lies over the navigation.
      const nav = holder.current!.closest("dialog")
        ? null
        : document.querySelector("[data-app-nav]");
      const { top = 0 } = nav?.getBoundingClientRect() ?? {};
      // On wide screens the navigation is at the side and begins at the top.
      const end = top > 0 ? Math.min(edge, top) : edge;
      const below = document.documentElement.clientHeight - end;
      const { style } = holder.current!;
      style.width = `${seen.width}px`;
      style.transform = `translate(${seen.left}px, ${end}px)`;
      style.setProperty("--below", `${below}px`);
      setCover(editor.state, {
        top: seen.top,
        bottom: seen.height - end + box.current!.offsetHeight,
      });
    };
    const resize = () => {
      place();
      const { height } = seenArea();
      if (before - height > KEYBOARD_HEIGHT) showCursor();
      before = height;
    };
    /** The bar may have come over the line that somebody has just touched. */
    const select = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.getMeta("pointer")) showCursor();
    };
    place();
    const { visualViewport: view } = window;
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", place, { passive: true });
    view?.addEventListener("resize", resize);
    view?.addEventListener("scroll", place);
    editor.on("selectionUpdate", select);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", place);
      view?.removeEventListener("resize", resize);
      view?.removeEventListener("scroll", place);
      editor.off("selectionUpdate", select);
      if (!editor.isDestroyed) setCover(editor.state, { top: 0, bottom: 0 });
    };
  }, [editor, box, isShown]);

  if (!isShown) return null;
  const mod = isMacOS() ? "Meta" : "Control";
  return (
    <>
      {/* The last line has to get out from behind the bar. */}
      {isLast && <div aria-hidden="true" className="h-16" />}
      <div ref={holder} className="fixed top-0 left-0 z-20 h-0 w-full">
        <div
          ref={box}
          role="toolbar"
          aria-label={label}
          {...handlers}
          className="border-line bg-surface text-fg absolute inset-x-0 bottom-0 flex touch-pan-x justify-between overflow-x-auto overscroll-contain border-t pr-[env(safe-area-inset-right)] pb-[max(0px,calc(env(safe-area-inset-bottom)-var(--below,0px)))] pl-[env(safe-area-inset-left)]"
        >
          {isMarking && (
            <div className="border-line flex shrink-0 border-r">
              <SelectionControls editor={editor} onNotice={onNotice} />
            </div>
          )}
          {TOOLS.map((tool, index) => {
            const isUsable = usable[index] === "1";
            const opens = "opens" in tool ? tool.opens : null;
            return (
              <Button
                key={tool.label}
                look="quiet"
                icon={tool.icon}
                label={tool.label}
                aria-haspopup={opens ? "dialog" : undefined}
                aria-keyshortcuts={tool.keys && `${mod}+${tool.keys}`}
                // A button that is disabled would take the focus out of the text, and the keyboard with it.
                aria-disabled={!isUsable}
                className="shrink-0 focus-visible:-outline-offset-2 aria-disabled:opacity-60"
                onClick={() => {
                  if (!isUsable) return;
                  if ("run" in tool) tool.run(editor);
                  else setTool(editor.view, tool.opens);
                }}
              />
            );
          })}
        </div>
      </div>
      <TouchSheets editor={editor} />
    </>
  );
}
