"use client";

import type { Editor } from "@tiptap/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import type { UploadPlace } from "../uploads/uploads";
import type { PageDisplay } from "../editable-page";
import { OutlineButtonRoom } from "../page-outline-button";
import { useSetLiveOutline } from "../page-outline-source";
import { LiveApps, type LiveApp } from "../apps/embed/live-apps";
import { LiveBases } from "../bases/live-bases";
import { createBoardAction } from "../board-actions";
import { followChanges } from "../follow-changes";
import { findTargetsAction } from "../link-actions";
import type { Lock } from "../lock-people";
import { loadSharedTitlesAction, loadTitlesAction } from "./actions";
import {
  loadFileStatesAction,
  loadSharedFileStatesAction,
} from "./files/actions";
import { findAppsAction } from "./apps/actions";
import type { AppSource } from "./apps/sheet";
import { LiveBlocks, type BaseSource } from "./bases/live";
import type { BoardSource } from "./boards/sheet";
import { ShownBoards } from "./boards/shown";
import { FileStates } from "./files/states";
import { previewsFrom } from "./links/source";
import { LiveEditor, type LiveWords } from "./live-editor";
import { mentionsFrom } from "./mention-search";
import { headingsOf, putCursor } from "./outline";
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
  /** As the server showed the page. */
  lock?: Lock | null;
  /** Whether the account may make a base for the page, when it is not locked. */
  canCreateBase?: boolean;
  onDisplay: (display: PageDisplay) => void;
  /** Whether nothing but empty paragraphs is written, as createFromTemplate asks for. */
  onEmptyChange?: (isEmpty: boolean) => void;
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
      "Qatlas One wurde aktualisiert. Lade die Seite neu, um weiterzuschreiben.",
    newer_page:
      "Diese Seite wurde mit einer neueren Version von Qatlas One geschrieben. Du kannst sie nur lesen.",
  },
  offline: "Du kannst die Seite lesen, aber gerade nicht schreiben.",
  cannotShow:
    "Diese Seite enthält Bausteine, die sich hier nicht bearbeiten lassen. Du kannst sie lesen.",
  manyBlocks: "Diese Seite hat",
};

/** The boards that a page can show, and new ones in its place. */
function boardsOf(
  pageId: string,
  { kind, id }: UploadPlace,
): BoardSource | undefined {
  if (kind === "base") return undefined;
  return {
    find: (text) =>
      findTargetsAction(
        { kind: "page", id: pageId },
        { text, kinds: ["board"], browse: true },
      ),
    create: (name) => createBoardAction({ kind, id }, name),
  };
}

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
  const { accountId, workspaceId, place, pageId, canCreateBase } = props;
  const { lock = null } = props;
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
  const [shownBoards] = useState(() => new ShownBoards());
  useEffect(() => {
    if (isShared) return;
    const following = followChanges({
      workspaceId,
      concerns: ({ type, id, kind }) =>
        (type === "board" && shownBoards.has(id)) || kind.startsWith("access_"),
      refresh() {
        shownBoards.changed();
        following.refreshed();
      },
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId, shownBoards, isShared]);
  const [bases] = useState<BaseSource>(() => ({
    pageId,
    blocks: new LiveBlocks(),
    canCreate: canCreateBase === true,
    find: (text) =>
      findTargetsAction(
        { kind: "page", id: pageId },
        { text, kinds: ["base"], browse: true },
      ),
  }));
  const { blocks } = bases;
  const shownBases = useSyncExternalStore(
    blocks.subscribe,
    blocks.read,
    blocks.read,
  );
  const [apps] = useState<AppSource>(() => ({
    blocks: new LiveBlocks<LiveApp>(),
    find: (text) => findAppsAction(pageId, text),
  }));
  const shownApps = useSyncExternalStore(
    apps.blocks.subscribe,
    apps.blocks.read,
    apps.blocks.read,
  );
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
  const editor = (
    <LiveEditor
      accountId={accountId}
      placeId={id ?? null}
      pageId={pageId}
      schema="page"
      files={files}
      fileStates={states}
      shownBoards={shownBoards}
      words={WORDS}
      lock={lock}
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
        boards: boardsOf(pageId, place),
        bases,
        apps,
        dropsFrom: workspaceId,
      })}
      action={() => <OutlineButtonRoom />}
      onEdit={(editor) => {
        outline.read(editor);
        props.onEmptyChange?.(
          editor.state.doc.content.content.every(
            (node) => node.type.name === "paragraph" && node.childCount === 0,
          ),
        );
      }}
      onDisplay={outline.show}
    />
  );
  return (
    <>
      {editor}
      {!isShared && (
        <>
          <LiveBases
            workspaceId={workspaceId}
            pageId={pageId}
            bases={shownBases}
            isPageLocked={lock !== null}
            onChange={() => blocks.changed()}
          />
          <LiveApps
            workspaceId={workspaceId}
            accountId={accountId}
            apps={shownApps}
            isPageLocked={lock !== null}
            onChange={() => apps.blocks.changed()}
          />
        </>
      )}
    </>
  );
}
