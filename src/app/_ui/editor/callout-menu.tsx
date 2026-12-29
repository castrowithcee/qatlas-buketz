"use client";

import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { useEffect, useRef, useState } from "react";
import { focusMenu, MenuPopover, type MenuItem } from "../menu";
import { deleteBlock } from "./block-commands";
import {
  calloutColorEntries,
  calloutKindEntries,
  withPossible,
  type MenuEntry,
} from "./block-menu";
import { blocksBetween, type FindBlocks } from "./block-range";
import { applyChange } from "./change";
import { EntryLabel } from "./entry-label";
import { useEditorValue } from "./use-editor";

const ICON_PART = "button[data-part=icon]";
const ICON = `aside[data-block=callout] > ${ICON_PART}`;

/** The menu behind the icon of a callout. It leaves the cursor where it is. */
export function CalloutMenu({ editor }: { editor: Editor }) {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const { view } = editor;
    const { dom } = view;
    const iconOf = (event: Event) =>
      view.editable && event.target instanceof Element
        ? event.target.closest<HTMLElement>(ICON)
        : null;
    // Before the editor, which would move the cursor or split the block.
    const keep = (event: Event) => {
      if (!iconOf(event)) return;
      if (event.type === "mousedown") event.preventDefault();
      else event.stopPropagation();
    };
    const open = (event: Event) => {
      const found = iconOf(event);
      if (found) setId(idAt(view, found));
    };
    dom.addEventListener("mousedown", keep, true);
    dom.addEventListener("keydown", keep, true);
    dom.addEventListener("click", open);
    return () => {
      dom.removeEventListener("mousedown", keep, true);
      dom.removeEventListener("keydown", keep, true);
      dom.removeEventListener("click", open);
    };
  }, [editor]);
  return (
    id && (
      <OpenCalloutMenu
        key={id}
        editor={editor}
        id={id}
        onDone={() => setId(null)}
      />
    )
  );
}

/** The callout with this id, wherever it has moved to. Its elements are new ones as soon as somebody changes it. */
const calloutOf =
  (id: string): FindBlocks =>
  ({ doc }) => {
    let found: ReturnType<FindBlocks> = null;
    doc.descendants((node, pos) => {
      if (!found && node.type.name === "callout" && node.attrs.id === id) {
        found = blocksBetween(doc, pos, pos + node.nodeSize);
      }
      return !found && !node.isTextblock;
    });
    return found;
  };

/** Of the callout around this icon. */
function idAt(view: EditorView, icon: HTMLElement): string | null {
  const content = icon.parentElement!.querySelector(":scope > [data-content]")!;
  const id = view.state.doc.resolve(view.posAtDOM(content, 0)).parent.attrs.id;
  return typeof id === "string" ? id : null;
}

function OpenCalloutMenu({
  editor,
  id,
  onDone,
}: {
  editor: Editor;
  id: string;
  onDone: () => void;
}) {
  const { view } = editor;
  const popover = useRef<HTMLDivElement>(null);
  const [isColor, setColor] = useState(false);
  const state = useEditorValue(editor, (it) => it);
  const find = calloutOf(id);
  const blocks = find(state);
  const callout = blocks?.parent.child(blocks.startIndex);
  const isGone = !callout;

  function leave() {
    onDone();
    view.focus();
  }

  useEffect(() => {
    popover.current!.showPopover();
    focusMenu(popover.current!);
  }, []);
  // Somebody else has removed it.
  useEffect(() => {
    if (isGone) popover.current!.hidePopover();
  }, [isGone]);

  const entries: MenuEntry[] = !callout
    ? []
    : isColor
      ? [
          { id: "back", label: "Zurück", icon: "back" },
          ...calloutColorEntries(callout.attrs.color, find),
        ]
      : [
          ...calloutKindEntries(callout.attrs.kind, find),
          { id: "color", label: "Andere Farbe", icon: "palette" },
          {
            id: "delete",
            label: "Löschen",
            icon: "trash",
            change: deleteBlock(find),
          },
        ];
  const items: MenuItem[] = withPossible(state, entries).map((entry) => ({
    id: entry.id,
    label: <EntryLabel entry={entry} />,
    text: entry.label,
    tile: entry.color !== undefined,
    icon: entry.icon,
    disabled: entry.disabled,
    checked: entry.checked,
    more: entry.id === "color" || entry.id === "back",
    separated: entry.id === "color",
    danger: entry.id === "delete",
  }));

  return (
    <MenuPopover
      ref={popover}
      label={isColor ? "Farbe des Hinweises" : "Art des Hinweises"}
      items={items}
      anchor={() => {
        const dom = blocks && view.nodeDOM(blocks.start);
        const icon = dom instanceof HTMLElement && dom.querySelector(ICON_PART);
        return (icon || view.dom).getBoundingClientRect();
      }}
      onSelect={({ id }) => {
        if (id === "color" || id === "back") return setColor(id === "color");
        const change = entries.find((it) => it.id === id)?.change;
        if (change) applyChange(view, change);
      }}
      onClose={leave}
      onToggle={(isOpen) => {
        if (!isOpen && !view.isDestroyed) onDone();
      }}
    />
  );
}
