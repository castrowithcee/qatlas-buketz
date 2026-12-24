"use client";

import type { Editor } from "@tiptap/core";
import { useLayoutEffect } from "react";
import { Button } from "../../button";
import { placeBox } from "../../place-box";
import { applyChange, canChange } from "../change";
import { openTool } from "../tool-state";
import { useToolbar } from "../toolbar";
import { useEditorValue } from "../use-editor";
import { linkEntries } from "./actions";
import { linkTargetAt } from "./convert";

/**
 * Below the selected chip or card, the link at the cursor, and the chip that was just pasted. It takes no focus:
 * Alt+F10 leads into it.
 */
export function LinkMenu({ editor }: { editor: Editor }) {
  const { box, hasFocus, handlers } = useToolbar(editor);
  const shown = useEditorValue(editor, (state) => {
    const found = openTool(state) === null ? linkTargetAt(state) : null;
    return found && JSON.stringify(found);
  });
  const isShown = shown !== null && hasFocus;

  useLayoutEffect(() => {
    if (!isShown) return;
    const place = () => {
      const found = linkTargetAt(editor.state);
      if (!found) return;
      const start = editor.view.coordsAtPos(found.from);
      const dom = editor.view.nodeDOM(found.from);
      const bottom =
        found.form !== "link" && dom instanceof HTMLElement
          ? dom.getBoundingClientRect().bottom
          : editor.view.coordsAtPos(found.to, -1).bottom;
      placeBox(box.current!, { left: start.left, top: start.top, bottom });
    };
    place();
    // A card grows when its preview arrives.
    const dom = editor.view.nodeDOM(linkTargetAt(editor.state)?.from ?? -1);
    const observer = new ResizeObserver(place);
    if (dom instanceof HTMLElement) observer.observe(dom);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [editor, box, isShown, shown]);

  if (!isShown) return null;
  const found = linkTargetAt(editor.state)!;
  return (
    <div
      ref={box}
      role="toolbar"
      aria-label="Darstellung des Links"
      {...handlers}
      className="border-control bg-surface text-fg rounded-box fixed z-30 flex max-w-[calc(100vw-1rem)] flex-wrap overflow-y-auto border p-1 text-sm shadow-lg"
    >
      {linkEntries(editor.state, found).map(
        ({ id, label, checked, change }) => (
          <Button
            key={id}
            look="quiet"
            aria-pressed={checked}
            aria-disabled={!canChange(editor.state, change)}
            className="aria-pressed:bg-active aria-disabled:opacity-60"
            onClick={() => void applyChange(editor.view, change)}
          >
            {label}
          </Button>
        ),
      )}
    </div>
  );
}
