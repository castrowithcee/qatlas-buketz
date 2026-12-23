"use client";

import type { Editor } from "@tiptap/core";
import {
  useCallback,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { MENTION_PREFIX } from "@/lib/notifications/rules";
import {
  mentionSearched,
  usePeople,
  type Person,
  type SearchPeople,
} from "./mention-field";

// The format takes no address with the scheme of a mention. In the editor it is a path of the same length, so that
// the limit of the text stays right.
const STAND_IN = "/buketz-person/";
const ID = "(?=[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})";
const MENTION = new RegExp(MENTION_PREFIX + ID, "g");
const HIDDEN = new RegExp(STAND_IN + ID, "g");

export const hideMentions = (markdown: string) =>
  markdown.replace(MENTION, STAND_IN);
/** A space at the end of a line, as is left behind a chosen mention, would be written as a character reference. */
const SPACE_BEHIND = new RegExp(
  `(${MENTION_PREFIX}[0-9a-fA-F-]{36}\\))&#x20;(?=\n|$)`,
  "g",
);
export const showMentions = (markdown: string) =>
  markdown.replace(HIDDEN, MENTION_PREFIX).replace(SPACE_BEHIND, "$1");

/** The "@" in front of the cursor as `position:text`, a value that stays the same while it says the same. */
function queryIn(editor: Editor): string | null {
  const { selection, doc, schema } = editor.state;
  const { $from, empty, from } = selection;
  const { parent, parentOffset } = $from;
  if (!editor.isEditable || !editor.isFocused || !empty) return null;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  if ($from.marks().some(({ type }) => type.name === "code")) return null;
  const before = parent.textBetween(
    Math.max(0, parentOffset - 103),
    parentOffset,
    null,
    "\ufffc",
  );
  const text = mentionSearched(before);
  if (text === null) return null;
  const start = from - text.length - 1;
  // The "@" of a mention that is written already.
  if (doc.rangeHasMark(start, start + 1, schema.marks.link!)) return null;
  return `${start}:${text}`;
}

function insert({ state, view }: Editor, from: number, person: Person) {
  const { schema, selection } = state;
  const marks = state.doc.resolve(from).marks();
  const link = schema.marks.link!.create({ href: STAND_IN + person.id });
  const name = `@${person.name.replace(/\s+/g, " ")}`;
  view.dispatch(
    state.tr
      .replaceWith(from, selection.from, [
        schema.text(name, link.addToSet(marks)),
        schema.text(" ", marks),
      ])
      .scrollIntoView(),
  );
  view.focus();
}

/** Offers the people to mention beside the editor in `children`. */
export function EditorMentions({
  editor,
  search,
  isAbove = false,
  children,
}: {
  editor: Editor | null;
  search: SearchPeople | undefined;
  /** The list comes above the editor, for one at the bottom edge. */
  isAbove?: boolean;
  children: ReactNode;
}) {
  const subscribe = useCallback(
    (listener: () => void) => {
      editor?.on("transaction", listener);
      return () => void editor?.off("transaction", listener);
    },
    [editor],
  );
  const found = useSyncExternalStore(
    subscribe,
    () => (search && editor && !editor.isDestroyed ? queryIn(editor) : null),
    () => null,
  );
  const colon = found?.indexOf(":") ?? 0;
  const query =
    found === null
      ? null
      : { start: Number(found.slice(0, colon)), text: found.slice(colon + 1) };
  const people = usePeople(query, search, (person) =>
    insert(editor!, query!.start, person),
  );

  const { "aria-controls": list, "aria-activedescendant": active } =
    people.aria;
  useEffect(() => {
    if (!list || !editor) return;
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

  return (
    <div className={isAbove ? "flex flex-col-reverse gap-1" : "contents"}>
      {/* In front of the keys of the editor. */}
      <div onKeyDownCapture={people.onKeyDown}>{children}</div>
      {people.list}
    </div>
  );
}
