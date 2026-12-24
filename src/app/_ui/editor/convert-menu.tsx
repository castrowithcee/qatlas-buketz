"use client";

import type { Editor } from "@tiptap/core";
import { Menu } from "../menu";
import { applyChange } from "./change";
import { kindOf, refusalOf, turnIntoOf } from "./turn-into";
import { useEditorValue } from "./use-editor";

/** Names what the selected blocks are, and turns them into something else. */
export function ConvertMenu({
  editor,
  onChosen,
  onNotice,
}: {
  editor: Editor;
  onChosen: () => void;
  /** Says why nothing was turned. */
  onNotice: (message: string) => void;
}) {
  const kind = JSON.parse(
    useEditorValue(editor, (state) => JSON.stringify(kindOf(state))),
  ) as ReturnType<typeof kindOf>;
  const entries = turnIntoOf(editor.state);
  return (
    <Menu
      label="Umwandeln in"
      look="quiet"
      className="shrink-0 whitespace-nowrap"
      items={entries.map(({ id, label, icon }) => ({ id, label, icon }))}
      value={kind.id}
      onSelect={(id) => {
        const entry = entries.find((it) => it.id === id)!;
        if (id !== kind.id && !applyChange(editor.view, entry.change)) {
          onNotice(refusalOf(editor.state, entry));
        }
        onChosen();
      }}
    >
      <span className="sr-only">Umwandeln in, jetzt </span>
      {kind.label}
    </Menu>
  );
}
