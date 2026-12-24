"use client";

import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useRef } from "react";
import { Icon } from "../icons";
import { placeBox } from "../place-box";
import {
  chooseSlashBlock,
  pointToSlashBlock,
  SLASH_MENU_ID,
  slashKey,
  slashOptionId,
} from "./slash-state";
import { useEditorValue } from "./use-editor";

/** The blocks that fit to what was typed behind a slash. The focus stays in the text, which names the chosen one. */
export function SlashMenu({ editor }: { editor: Editor }) {
  const menu = useEditorValue(editor, (state) => slashKey.getState(state));
  const box = useRef<HTMLDivElement>(null);
  const from = menu?.from;
  const count = menu?.blocks.length;

  useLayoutEffect(() => {
    if (from === undefined) return;
    const place = () => {
      // The page may have changed since, until this menu is gone, too.
      if (from > editor.state.doc.content.size) return;
      placeBox(box.current!, editor.view.coordsAtPos(from));
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [editor, from, count]);

  const index = menu?.index;
  useLayoutEffect(() => {
    if (index === undefined) return;
    box.current
      ?.querySelector(`#${slashOptionId(index)}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [index, count]);

  if (!menu) return null;
  const groups = [...new Set(menu.blocks.map(({ group }) => group))];
  const option = ({ id, label, icon }: (typeof menu.blocks)[number]) => {
    const at = menu.blocks.findIndex((it) => it.id === id);
    return (
      <div
        key={id}
        id={slashOptionId(at)}
        role="option"
        aria-selected={at === menu.index}
        onMouseMove={() => pointToSlashBlock(editor.view, at)}
        onClick={() => chooseSlashBlock(editor.view, at)}
        className="aria-selected:bg-active min-h-target rounded-control aria-selected:outline-accent flex cursor-pointer items-center gap-3 px-3 text-sm -outline-offset-2 aria-selected:outline-2"
      >
        <Icon name={icon} />
        <span className="min-w-0 break-words">{label}</span>
      </div>
    );
  };
  return (
    <>
      <div
        ref={box}
        id={SLASH_MENU_ID}
        role="listbox"
        aria-label="Baustein einfügen"
        // The focus has to stay in the text.
        onMouseDown={(event) => event.preventDefault()}
        className="border-control bg-surface text-fg rounded-box fixed z-30 max-h-[50dvh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto border p-1 shadow-lg"
      >
        {groups.map((group) =>
          group === undefined ? (
            menu.blocks.map(option)
          ) : (
            <div key={group} role="group" aria-label={group}>
              <p
                aria-hidden="true"
                className="text-faint px-3 pt-1.5 pb-1 text-xs"
              >
                {group}
              </p>
              {menu.blocks.filter((it) => it.group === group).map(option)}
            </div>
          ),
        )}
        {menu.blocks.length === 0 && (
          <p className="text-muted px-3 py-2 text-sm">Kein Baustein gefunden</p>
        )}
      </div>
      <p role="status" className="sr-only">
        {menu.blocks.length === 0
          ? "Kein Baustein gefunden"
          : `${menu.blocks.length} Bausteine, Pfeiltasten zum Wählen`}
      </p>
    </>
  );
}
