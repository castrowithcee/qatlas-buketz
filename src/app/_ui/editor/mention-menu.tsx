"use client";

import type { Editor } from "@tiptap/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { MENTION_PREFIX, MENTION_PREFIXES } from "@/lib/notifications/rules";
import { placeBox } from "../place-box";
import { applyChange } from "./change";
import {
  mentionSearched,
  usePeople,
  type Person,
  type SearchPeople,
} from "./mention-field";

// A comment keeps a mention as a link. The format takes no address with that scheme. In the editor it is a path of the same length, so that
// the limit of the text stays right.
const STAND_IN = "/qatlas-one-person/";
const ID = "(?=[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})";
const MENTION = new RegExp(`(?:${MENTION_PREFIXES.join("|")})${ID}`, "g");
const HIDDEN = new RegExp(STAND_IN + ID, "g");

export const hideMentions = (markdown: string) =>
  markdown.replace(MENTION, STAND_IN);
/** A space at the end of a line, as is left behind a chosen mention, would be written as a character reference. */
const SPACE_BEHIND = new RegExp(
  `(${MENTION_PREFIX}[0-9a-fA-F-]{36}\\)|:mention\\[[^\\]]*\\]\\{[^}]*\\})&#x20;(?=\n|$)`,
  "g",
);
export const showMentions = (markdown: string) =>
  markdown.replace(HIDDEN, MENTION_PREFIX).replace(SPACE_BEHIND, "$1");

/** How a mention is written: as the object of the block format, or in a comment as a link. */
export type MentionStyle = "object" | "link";

/** The "@" in front of the cursor as `position:text`, a value that stays the same while it says the same. */
function queryIn(editor: Editor, style: MentionStyle): string | null {
  const { selection, doc, schema } = editor.state;
  const { $from, empty, from } = selection;
  const { parent, parentOffset } = $from;
  if (!editor.isEditable || !editor.isFocused || !empty) return null;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  if ($from.marks().some(({ type }) => type.name === "code")) return null;
  if (style === "object") {
    const at = $from.index();
    if (!parent.canReplaceWith(at, at, schema.nodes.mention!)) return null;
  }
  const before = parent.textBetween(
    Math.max(0, parentOffset - 103),
    parentOffset,
    null,
    "\ufffc",
  );
  const text = mentionSearched(before);
  // Behind "[[" a title is searched for, which may have an "@" in it.
  if (text === null || /\[\[[^[\]\ufffc]*$/.test(before)) return null;
  const start = from - text.length - 1;
  // The "@" of a mention that is written already.
  if (doc.rangeHasMark(start, start + 1, schema.marks.link!)) return null;
  return `${start}:${text}`;
}

function insert(
  { view }: Editor,
  from: number,
  person: Person,
  style: MentionStyle,
) {
  applyChange(view, (tr) => {
    const { schema } = tr.doc.type;
    const marks = tr.doc.resolve(from).marks();
    const link = schema.marks.link!.create({ href: STAND_IN + person.id });
    const mention =
      style === "object"
        ? schema.nodes.mention!.create({ account: person.id })
        : schema.text(
            `@${person.name.replace(/\s+/g, " ")}`,
            link.addToSet(marks),
          );
    tr.replaceWith(from, tr.selection.from, [mention, schema.text(" ", marks)]);
    return true;
  });
  view.focus();
}

/** The people to mention that fit to what was typed behind "@". The focus stays in the text. */
export function MentionMenu({
  editor,
  search,
  style,
}: {
  editor: Editor;
  search: SearchPeople;
  style: MentionStyle;
}) {
  const box = useRef<HTMLDivElement>(null);
  const subscribe = useCallback(
    (listener: () => void) => {
      editor.on("transaction", listener);
      return () => void editor.off("transaction", listener);
    },
    [editor],
  );
  const found = useSyncExternalStore(subscribe, () =>
    editor.isDestroyed ? null : queryIn(editor, style),
  );
  const colon = found?.indexOf(":") ?? 0;
  const start = found === null ? null : Number(found.slice(0, colon));
  const query =
    start === null ? null : { start, text: found!.slice(colon + 1) };
  const people = usePeople(query, search, (person) =>
    insert(editor, start!, person, style),
  );
  const { "aria-controls": list, "aria-activedescendant": active } =
    people.aria;

  useLayoutEffect(() => {
    if (start === null) return;
    const place = () => {
      if (start > editor.state.doc.content.size) return;
      placeBox(box.current!, editor.view.coordsAtPos(start));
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
  }, [editor, start, list, people.said]);

  useEffect(() => {
    if (!list) return;
    const { dom } = editor.view;
    const attributes = {
      "aria-autocomplete": "list",
      "aria-haspopup": "listbox",
      "aria-controls": list,
      "aria-activedescendant": active!,
    };
    for (const [name, value] of Object.entries(attributes)) {
      dom.setAttribute(name, value);
    }
    return () => {
      for (const name of Object.keys(attributes)) dom.removeAttribute(name);
    };
  }, [editor, list, active]);

  const onKey = useRef(people.onKeyDown);
  // Not later than the list itself: the next key may come before other effects run.
  useLayoutEffect(() => {
    onKey.current = people.onKeyDown;
  });
  useEffect(() => {
    // Around the text, to be in front of its own keys.
    const around = editor.view.dom.parentElement!;
    const listen = (event: KeyboardEvent) => onKey.current(event);
    around.addEventListener("keydown", listen, true);
    return () => around.removeEventListener("keydown", listen, true);
  }, [editor]);

  return (
    <div
      ref={box}
      className={`bg-surface text-fg rounded-box fixed z-30 max-h-[50dvh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto ${
        list
          ? "shadow-lg"
          : people.said
            ? "border-control border px-3 py-2 text-sm shadow-lg"
            : ""
      }`}
    >
      {people.list}
    </div>
  );
}
