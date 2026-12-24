"use client";

import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import type { UploadPlace } from "../uploads/uploads";
import type { PageDisplay } from "../editable-page";
import { OutlineButtonRoom } from "../page-outline-button";
import { useSetLiveOutline } from "../page-outline-source";
import { followChanges } from "../follow-changes";
import { loadTitlesAction } from "./actions";
import { loadFileStatesAction } from "./files/actions";
import { FileStates } from "./files/states";
import { previewsFrom } from "./links/source";
import { LiveEditor, type LiveWords } from "./live-editor";
import { mentionsFrom } from "./mention-search";
import { headingsOf, putCursor } from "./outline";
import { findFrom } from "./reference-search";

export type PageEditorProps = {
  accountId: string;
  workspaceId: string;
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

const NO_OUTLINE = { headings: [], focus: () => false };

/** Tells what stands beside the page its headings as they are now, also those that others write. */
function useLiveOutline(onDisplay: PageEditorProps["onDisplay"]) {
  const set = useSetLiveOutline();
  const editor = useRef<Editor>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const focus = useCallback(
    (id: string) => editor.current !== null && putCursor(editor.current, id),
    [],
  );

  function read(changed: Editor) {
    clearTimeout(timer.current);
    if (changed.isDestroyed) return;
    editor.current = changed;
    const { headings, isLoading } = headingsOf(changed);
    set((now) =>
      now?.focus === focus &&
      JSON.stringify(now.headings) === JSON.stringify(headings)
        ? now
        : { headings, focus },
    );
    // A title that arrives is no change of the text.
    if (isLoading) timer.current = setTimeout(() => read(changed), 500);
  }
  const show = useCallback(
    (display: PageDisplay) => {
      if (display !== "editor") {
        clearTimeout(timer.current);
        editor.current = null;
        // Those of the HTML count again, if that is what is shown.
        set(display === "html" ? null : NO_OUTLINE);
      }
      onDisplay(display);
    },
    [set, onDisplay],
  );
  return { read, show };
}

/** The page to write in. */
export function PageEditor(props: PageEditorProps) {
  const outline = useLiveOutline(props.onDisplay);
  const { accountId, workspaceId, placeKind, placeId, pageId, maxFileBytes } =
    props;
  const [states] = useState(() => new FileStates(loadFileStatesAction));
  // What the virus scan says arrives with the changes of the files.
  useEffect(() => {
    const following = followChanges({
      workspaceId,
      concerns: ({ type }) => type === "file",
      refresh: () => void states.refresh().then(() => following.refreshed()),
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId, states]);
  const files = useMemo(
    () => ({
      accountId,
      pageId,
      place: { kind: placeKind, id: placeId },
      maxBytes: maxFileBytes,
      states,
    }),
    [accountId, placeKind, placeId, pageId, maxFileBytes, states],
  );
  return (
    <LiveEditor
      {...props}
      schema="page"
      files={files}
      words={WORDS}
      loadTitles={(targets) => loadTitlesAction(props.pageId, targets)}
      findTargets={findFrom("page", props.pageId)}
      previews={previewsFrom("page", props.pageId)}
      mentions={mentionsFrom("page", props.pageId)}
      action={() => <OutlineButtonRoom />}
      onEdit={outline.read}
      onDisplay={outline.show}
    />
  );
}
