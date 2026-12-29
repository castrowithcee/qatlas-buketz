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

const ICON = "aside[data-block=callout] > button[data-part=icon]";

/** The menu behind the icon of a callout. It leaves the cursor where it is. */
export function CalloutMenu({ editor }: { editor: Editor }) {
  const [icon, setIcon] = useState<HTMLElement | null>(null);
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
      if (found) setIcon(found);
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
    icon && (
      <OpenCalloutMenu
        editor={editor}
        icon={icon}
        onDone={() => setIcon(null)}
      />
    )
  );
}

/** The callout of this icon, wherever it has moved to. */
const calloutOf =
  (view: EditorView, icon: HTMLElement): FindBlocks =>
  ({ doc }) => {
    const content = icon.parentElement?.querySelector(
      ":scope > [data-content]",
    );
    if (!content?.isConnected) return null;
    const pos = view.posAtDOM(content, 0) - 1;
    const node = doc.nodeAt(pos);
    return node?.type.name === "callout"
      ? blocksBetween(doc, pos, pos + node.nodeSize)
      : null;
  };

function OpenCalloutMenu({
  editor,
  icon,
  onDone,
}: {
  editor: Editor;
  icon: HTMLElement;
  onDone: () => void;
}) {
  const { view } = editor;
  const popover = useRef<HTMLDivElement>(null);
  const [isColor, setColor] = useState(false);
  const state = useEditorValue(editor, (it) => it);
  const find = calloutOf(view, icon);
  const callout = find(state)?.parent.maybeChild(find(state)!.startIndex);

  function leave() {
    onDone();
    view.focus();
  }

  useEffect(() => {
    popover.current!.showPopover();
    focusMenu(popover.current!);
  }, []);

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
      anchor={() => icon.getBoundingClientRect()}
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
