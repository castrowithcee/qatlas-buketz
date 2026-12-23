"use client";

import type { Editor } from "@tiptap/core";
import { useMemo, useState } from "react";
import type { Heading } from "@/lib/pages/format/html";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import type { UploadPlace } from "../uploads/uploads";
import type { PageDisplay } from "../editable-page";
import { Outline } from "../page-outline";
import { loadTitlesAction } from "./actions";
import { LiveEditor, type LiveWords } from "./live-editor";

export type PageEditorProps = {
  accountId: string;
  placeKind: UploadPlace["kind"];
  placeId: string;
  pageId: string;
  maxFileBytes: number;
  onDisplay: (display: PageDisplay) => void;
};

const WORDS: LiveWords = {
  field: "Inhalt der Seite",
  toolbar: "Seite bearbeiten",
  people: "Auch auf dieser Seite",
  agent: "Ein Agent hat diese Seite geändert.",
  refused: {
    too_many_blocks: `Eine Seite hat höchstens ${MAX_BLOCKS.toLocaleString("de-DE")} Bausteine. Lege für mehr eine weitere Seite an.`,
  },
  end: {
    read_only: "Du darfst diese Seite nur noch lesen.",
    gone: "Diese Seite gibt es nicht mehr, oder du darfst sie nicht mehr sehen.",
    signed_out: "Du bist abgemeldet und kannst hier gerade nicht schreiben.",
    full: "Gerade haben zu viele Personen Seiten zum Schreiben offen. Du kannst die Seite lesen.",
    outdated:
      "Buketz wurde aktualisiert. Lade die Seite neu, um weiterzuschreiben.",
    newer_page:
      "Diese Seite wurde mit einer neueren Version von Buketz geschrieben. Du kannst sie nur lesen.",
  },
  offline: "Du kannst die Seite lesen, aber gerade nicht schreiben.",
  cannotShow:
    "Diese Seite enthält Bausteine, die sich hier nicht bearbeiten lassen. Du kannst sie lesen.",
  manyBlocks: "Diese Seite hat",
};

function headingsOf(editor: Editor): Heading[] {
  const headings: Heading[] = [];
  editor.state.doc.descendants((node) => {
    const { id, level } = node.attrs;
    const text = node.textContent.trim();
    if (node.type.name === "heading" && id && text) {
      headings.push({ id: `block-${id}`, level, text });
    }
    return !node.isTextblock && !node.isAtom;
  });
  return headings;
}

/** The page to write in. */
export function PageEditor(props: PageEditorProps) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const { accountId, placeKind, placeId, pageId, maxFileBytes } = props;
  const files = useMemo(
    () => ({
      accountId,
      pageId,
      place: { kind: placeKind, id: placeId },
      maxBytes: maxFileBytes,
    }),
    [accountId, placeKind, placeId, pageId, maxFileBytes],
  );
  return (
    <LiveEditor
      {...props}
      schema="page"
      files={files}
      words={WORDS}
      loadTitles={(targets) => loadTitlesAction(props.pageId, targets)}
      outline={<Outline headings={headings} />}
      onSettled={(editor) => {
        const now = headingsOf(editor);
        setHeadings((before) =>
          JSON.stringify(before) === JSON.stringify(now) ? before : now,
        );
      }}
    />
  );
}
