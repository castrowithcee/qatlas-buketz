"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { createTypes } from "@/lib/pages/collab/create-types";
import { readMarkdownText } from "@/lib/pages/collab/read-text";
import { FRAGMENT } from "@/lib/pages/collab/shape";
import { writeText } from "@/lib/pages/collab/text-output";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import {
  FORMAT_VERSION,
  type Page,
  type UnknownNode,
} from "@/lib/pages/format/types";
import { EditorArea } from "./editor-area";
import type { PreviewSource } from "./links/previews";
import type { SearchPeople } from "./mention-field";
import { hideMentions, showMentions, type MentionStyle } from "./mention-menu";
import { nodeJson } from "./node-json";
import type { FindTargets } from "./reference";
import { textLimit, withAttrs } from "./text-limit";
import type { LoadTitles } from "./titles";

/**
 * Markdown of what stands in the editor. Lines of `source` that nobody changed keep every character.
 *
 * shortcut: reads the whole text on every change, delay it once long descriptions make typing slow.
 */
function textOf(source: string, { state: { doc } }: Editor): string {
  const write = (content: UnknownNode[]) =>
    writeText(source, {
      formatVersion: FORMAT_VERSION,
      type: "doc",
      content,
    } as Page);
  const text = write(doc.children.map((it) => withAttrs(nodeJson(it))));
  const isEmpty =
    doc.childCount === 1 &&
    doc.firstChild!.type.name === "paragraph" &&
    doc.firstChild!.childCount === 0;
  // The paragraph to write in is no empty line of the text.
  return isEmpty && text !== source ? write([]) : text;
}

/** The editor over a text, on a document that is only in this browser. A new `source` needs a new one. */
export function MarkdownEditor({
  label,
  source,
  maxLength,
  isWritable,
  loadTitles,
  findTargets,
  previews,
  mentions,
  mentionStyle,
  compact,
  pinned = false,
  plain = false,
  hint,
  onReady,
  onChange,
  onNotice,
  onCannotShow,
}: {
  label: string;
  /** The text to begin with. Later ones are not looked at. */
  source: string;
  maxLength: number;
  isWritable: boolean;
  loadTitles: LoadTitles;
  findTargets?: FindTargets;
  previews?: PreviewSource;
  /** With it "@" offers people to mention. */
  mentions?: SearchPeople;
  mentionStyle: MentionStyle;
  compact?: boolean;
  pinned?: boolean;
  plain?: boolean;
  hint?: string;
  onReady: (editor: Editor) => void;
  onChange: (text: string) => void;
  onNotice: (message: string) => void;
  onCannotShow: () => void;
}) {
  const [start] = useState(() => {
    const hidden = hideMentions(source);
    const { page, places } = readMarkdownText(hidden, "text");
    const doc = new Y.Doc();
    if (places) {
      doc.getXmlFragment(FRAGMENT).insert(0, createTypes(page.content ?? []));
    }
    return { given: source, source: hidden, doc, isReadable: places !== null };
  });
  const last = useRef(source);
  const [editor, setEditor] = useState<Editor | null>(null);
  // In time for a focus that is given back in a layout effect.
  useLayoutEffect(() => {
    editor?.setEditable(isWritable, false);
  }, [editor, isWritable]);
  const words = useMemo(
    () => ({
      field: label,
      hint,
      toolbar: `${label} bearbeiten`,
      refused: {
        text_too_long: `Hier sind höchstens ${maxLength.toLocaleString("de-DE")} Zeichen möglich.`,
        too_many_blocks: `Hier sind höchstens ${MAX_BLOCKS.toLocaleString("de-DE")} Bausteine möglich.`,
      },
    }),
    [label, hint, maxLength],
  );
  const limit = useMemo(() => textLimit(maxLength), [maxLength]);
  useEffect(() => {
    if (!start.isReadable) onCannotShow();
  }, [start, onCannotShow]);

  if (!start.isReadable) return null;
  return (
    <div
      className={`min-w-0 text-base ${plain ? "quiet-text" : "border-control rounded-control border px-2 md:[&_.ProseMirror]:pl-4"} ${pinned ? "max-h-40 overflow-y-auto [&_.ProseMirror]:min-h-0" : compact ? "[&_.ProseMirror]:min-h-11" : "[&_.ProseMirror]:min-h-24"}`}
    >
      <EditorArea
        doc={start.doc}
        schema="text"
        words={words}
        limit={limit}
        isWritable={isWritable}
        loadTitles={loadTitles}
        findTargets={findTargets}
        previews={previews}
        mentions={mentions}
        mentionStyle={mentionStyle}
        onChange={(changed) => {
          if (changed !== editor) {
            setEditor(changed);
            onReady(changed);
          }
          const written = textOf(start.source, changed);
          const text =
            written === start.source ? start.given : showMentions(written);
          if (text === last.current) return;
          last.current = text;
          onChange(text);
        }}
        onNotice={onNotice}
        onCannotShow={onCannotShow}
      />
    </div>
  );
}
