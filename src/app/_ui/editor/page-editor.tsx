"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";
import type { Heading } from "@/lib/pages/format/html";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import type { UploadPlace } from "../uploads/uploads";
import type { PageDisplay } from "../editable-page";
import { Outline } from "../page-outline";
import { followChanges } from "../follow-changes";
import { loadSharedTitlesAction, loadTitlesAction } from "./actions";
import {
  loadFileStatesAction,
  loadSharedFileStatesAction,
} from "./files/actions";
import { FileStates } from "./files/states";
import { previewsFrom } from "./links/source";
import { LiveEditor, type LiveWords } from "./live-editor";
import { mentionsFrom } from "./mention-search";
import { findFrom } from "./reference-search";

export type PageEditorProps = {
  accountId: string;
  workspaceId: string;
  pageId: string;
  /**
   * Where the page lies. Null for one that the account has through a share alone: no files can be
   * attached then, and neither people nor pages are offered to be named.
   */
  place: (UploadPlace & { maxFileBytes: number }) | null;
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
  const { accountId, workspaceId, place, pageId, onDisplay } = props;
  const isShared = place === null;
  const [states] = useState(
    () =>
      new FileStates(
        isShared
          ? (ids) => loadSharedFileStatesAction(pageId, ids)
          : loadFileStatesAction,
      ),
  );
  // What the virus scan says arrives with the changes of the files, which nobody is told of a shared page.
  useEffect(() => {
    if (isShared) return;
    const following = followChanges({
      workspaceId,
      concerns: ({ type }) => type === "file",
      refresh: () => void states.refresh().then(() => following.refreshed()),
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId, states, isShared]);
  const { kind, id, maxFileBytes } = place ?? {};
  const files = useMemo(
    () =>
      kind && id && maxFileBytes !== undefined
        ? {
            accountId,
            pageId,
            place: { kind, id },
            maxBytes: maxFileBytes,
          }
        : undefined,
    [accountId, kind, id, pageId, maxFileBytes],
  );
  return (
    <LiveEditor
      accountId={accountId}
      placeId={id ?? null}
      pageId={pageId}
      onDisplay={onDisplay}
      schema="page"
      files={files}
      fileStates={states}
      words={WORDS}
      loadTitles={(targets) =>
        isShared
          ? loadSharedTitlesAction(pageId, targets)
          : loadTitlesAction(pageId, targets)
      }
      previews={
        isShared
          ? previewsFrom("workspace", workspaceId)
          : previewsFrom("page", pageId)
      }
      {...(!isShared && {
        findTargets: findFrom("page", pageId),
        mentions: mentionsFrom("page", pageId),
      })}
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
