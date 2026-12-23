"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useRef, useState } from "react";
import { controlClass } from "../choice";
import { focusMenu, MenuItems, onMenuKey } from "../menu";
import { Sheet } from "../sheet";
import { useBlockMenu } from "./block-handle";
import { searchCatalog } from "./catalog";
import { canChange } from "./change";
import { FormatControls, LinkForm } from "./format-bar";
import { openTool } from "./tool-state";
import { leaveTool, useEditorValue } from "./use-editor";

/** So high that a field at the top stays above an on-screen keyboard, however little there is below it. */
const TALL = "flex min-h-[60dvh] flex-col gap-3";

/** What the bar opens. Closed they lead back into the text, where it was left. */
export function TouchSheets({ editor }: { editor: Editor }) {
  const tool = useEditorValue(editor, openTool);
  const close = () => leaveTool(editor);
  switch (tool) {
    case "insert":
      return <InsertSheet editor={editor} />;
    case "block":
      return <BlockSheet editor={editor} />;
    case "format":
      return (
        <Sheet title="Format" onClose={close}>
          <div
            role="group"
            aria-label="Text formatieren"
            className="flex flex-wrap gap-1"
          >
            <FormatControls editor={editor} />
          </div>
        </Sheet>
      );
    case "link":
      return (
        <Sheet title="Link" onClose={close} footer={null}>
          <div className={TALL}>
            <LinkForm editor={editor} />
          </div>
        </Sheet>
      );
    default:
      return null;
  }
}

/** The blocks of the slash menu that can stand at the cursor. */
function InsertSheet({ editor }: { editor: Editor }) {
  const [query, setQuery] = useState("");
  const blocks = searchCatalog(query).filter(({ insert }) =>
    canChange(editor.state, insert),
  );
  const choose = (id?: string) => {
    const block = id ? blocks.find((it) => it.id === id) : blocks[0];
    if (block) leaveTool(editor, block.insert);
  };
  return (
    <Sheet
      title="Baustein einfügen"
      onClose={() => leaveTool(editor)}
      footer={null}
    >
      <div className={TALL}>
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            // The form of a surrounding page is another one.
            event.stopPropagation();
            if (query.trim()) choose();
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            <span>Baustein suchen</span>
            <input
              type="search"
              name="block"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="go"
              className={controlClass}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </form>
        <p role="status" className={blocks.length > 0 ? "sr-only" : "text-sm"}>
          {blocks.length === 0
            ? "Kein Baustein gefunden"
            : query.trim() &&
              (blocks.length === 1
                ? "1 Baustein"
                : `${blocks.length} Bausteine`)}
        </p>
        <div role="menu" aria-label="Bausteine" onKeyDown={onMenuKey}>
          <MenuItems items={blocks} onSelect={({ id }) => choose(id)} />
        </div>
      </div>
    </Sheet>
  );
}

function BlockSheet({ editor }: { editor: Editor }) {
  const close = () => leaveTool(editor);
  const { title, items, select } = useBlockMenu(editor, close);
  const menu = useRef<HTMLDivElement>(null);
  // Other items of the same menu: the focus was on one that is gone.
  const shown = items.map((it) => it.id).join();
  const before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    focusMenu(menu.current!);
  }, [shown]);
  return (
    <Sheet title={title} onClose={close} footer={null}>
      <div ref={menu} role="menu" aria-label={title} onKeyDown={onMenuKey}>
        <MenuItems items={items} onSelect={({ id }) => select(id)} />
      </div>
    </Sheet>
  );
}
