"use client";

import type { Editor, Extension } from "@tiptap/core";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { authClient } from "@/lib/auth/client";
import { MAX_BLOCKS } from "@/lib/pages/format/limits";
import type { SchemaName } from "@/lib/pages/format/validate";
import { Button } from "../button";
import type { PageDisplay } from "../editable-page";
import { Notice } from "../form";
import { Icon } from "../icons";
import type { Lock } from "../lock-people";
import { SaveMark, type SaveState } from "../save-state";
import type { AppSource } from "./apps/sheet";
import type { BaseSource } from "./bases/live";
import type { BoardSource } from "./boards/sheet";
import type { ShownBoards } from "./boards/shown";
import { EditorArea, type AreaWords } from "./editor-area";
import type { FilesConfig } from "./files/plugin";
import type { FileStates } from "./files/states";
import type { PreviewSource } from "./links/previews";
import type { SearchPeople } from "./mention-field";
import { countBlocks, type Refusal } from "./limits";
import {
  openPageSession,
  type PageEnd,
  type PageSession,
  type PageState,
  type PageTarget,
} from "./page-session";
import { People } from "./people";
import type { FindTargets } from "./reference";
import type { LoadTitles } from "./titles";

export type LiveWords = AreaWords & {
  /** Heads the list of who else has it open. */
  people: string;
  agent: string;
  end: Record<PageEnd, string>;
  /** There was no connection yet. */
  offline: string;
  cannotShow: string;
  /** Goes on with the number of blocks. */
  manyBlocks: string;
};

const CLOSED: PageState = {
  doc: null,
  presence: null,
  save: "confirmed",
  isOffline: false,
  lock: null,
  end: null,
};

/** The page is open as long as somebody listens. */
function sessionStore(options: Parameters<typeof openPageSession>[0]) {
  let session: PageSession | null = null;
  /** The same, also once nobody listens any more. */
  let last: PageSession | null = null;
  return {
    getState: () => session?.getState() ?? CLOSED,
    subscribe(listener: () => void) {
      const opened = openPageSession(options);
      session = last = opened;
      opened.subscribe(listener);
      return () => {
        session = null;
        opened.release();
      };
    },
    retry: () => session?.retry(),
    isSaved: () => last === null || last.getState().save === "confirmed",
  };
}

/** From here on the author is told how much room is left. */
const MANY_BLOCKS = 0.8 * MAX_BLOCKS;

const OWN_TEXT =
  " Was du geschrieben hast, liegt auf diesem Gerät und geht nicht verloren.";

async function whoAmI(): Promise<string | null> {
  const { data, error } = await authClient.getSession();
  if (error) throw new Error("No answer");
  return data?.user.id ?? null;
}

/** A text that several people write at once, with everything to be told about how it is stored. */
export function LiveEditor({
  accountId,
  placeId,
  pageId,
  taskId,
  schema,
  words,
  limit,
  files,
  fileStates,
  boards,
  dropsFrom,
  shownBoards,
  bases,
  apps,
  loadTitles,
  findTargets,
  previews,
  mentions,
  isPaused = false,
  lock: shownLock = null,
  head,
  action,
  onEdit,
  onDisplay,
}: PageTarget & {
  accountId: string;
  /** Null for a page that is shared with the account. */
  placeId: string | null;
  schema: SchemaName;
  /** Stays the same one, like the next. */
  words: LiveWords;
  limit?: (onRefused: (code: Refusal) => void) => Extension;
  files?: FilesConfig;
  fileStates?: FileStates;
  boards?: BoardSource;
  /** The workspace whose objects can be dropped on a page. */
  dropsFrom?: string;
  shownBoards?: ShownBoards;
  bases?: BaseSource;
  apps?: AppSource;
  loadTitles: LoadTitles;
  findTargets?: FindTargets;
  previews?: PreviewSource;
  mentions?: SearchPeople;
  /** Nothing can be written for now. Afterwards it is tried again by itself. */
  isPaused?: boolean;
  /** Why it cannot be written in, as what stands around the text says. */
  lock?: Lock | null;
  /** In front of the state, in the bar that stays in view. */
  head?: ReactNode;
  /** At the end of that bar. `tell` shows a message until the next change. */
  action?: (save: SaveState, tell: (message: string) => void) => ReactNode;
  /** Somebody has changed the text. Also once in the beginning. */
  onEdit?: (editor: Editor) => void;
  onDisplay: (display: PageDisplay) => void;
}) {
  const router = useRouter();
  const store = useMemo(
    () =>
      sessionStore({
        accountId,
        placeId,
        ...(taskId === undefined ? { pageId: pageId! } : { taskId }),
        whoAmI,
      }),
    [accountId, placeId, pageId, taskId],
  );
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const { doc, presence, save, isOffline, end } = state;

  const drops = useMemo(
    () =>
      dropsFrom !== undefined && pageId !== undefined
        ? { pageId, workspaceId: dropsFrom, isSaved: store.isSaved }
        : undefined,
    [dropsFrom, pageId, store],
  );
  const [cannotShow, setCannotShow] = useState(false);
  const [blocks, setBlocks] = useState(0);
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function changed(editor: Editor) {
    setNotice("");
    onEdit?.(editor);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (editor.isDestroyed) return;
      setBlocks(countBlocks(editor.state.doc));
    }, 300);
  }

  useEffect(() => {
    if (!isPaused) store.retry();
  }, [isPaused, store]);

  // A page that is gone takes its text along, a task may come back.
  const isGone = end === "gone" && taskId === undefined;
  const isShown = doc !== null && !cannotShow;
  const display = isGone ? "nothing" : isShown ? "editor" : "html";
  // Before the browser paints, or both would stand there for a moment.
  useLayoutEffect(() => {
    onDisplay(display);
    return () => onDisplay("html");
  }, [display, onDisplay]);

  // The server knows better than this page what the account still may see and do.
  const isLost = end === "gone" || end === "read_only";
  useEffect(() => {
    if (isLost) router.refresh();
  }, [isLost, router]);
  // The service may tell it first, and nobody else tells who has the page through a share.
  const isOutdated = doc !== null && state.lock !== shownLock;
  useEffect(() => {
    if (isOutdated) router.refresh();
  }, [isOutdated, router]);
  const lock = state.lock ?? shownLock;

  const hasOwnText = save === "local" || save === "saving";
  const canRetry =
    !isPaused &&
    !isGone &&
    ["full", "read_only", "signed_out", "gone"].includes(end ?? "");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* Stays in view on a long page. Without writing it has nothing to say. */}
      {!lock && (
        <div
          className={`bg-bg sticky top-(--top-bar) z-10 flex min-h-11 items-center gap-2 py-1 ${head ? "flex-wrap" : ""}`}
        >
          {head}
          {!isGone && <SaveMark state={save} isOffline={isOffline} />}
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {isShown && presence && (
              <People presence={presence} label={words.people} />
            )}
            {action?.(save, setNotice)}
          </div>
          {/* Over the text, which would jump otherwise, and gone with the next change. */}
          {notice && (
            <div className="absolute inset-x-0 top-full">
              <Notice tone="error">{notice}</Notice>
            </div>
          )}
        </div>
      )}
      <div role="status" className="empty:hidden">
        {end ? (
          <div className="border-control rounded-box flex flex-wrap items-center gap-2 border p-3 text-sm">
            <p className="min-w-0 flex-1 basis-60">
              {words.end[end]}
              {hasOwnText && OWN_TEXT}
            </p>
            {canRetry && (
              <Button onClick={store.retry}>Erneut versuchen</Button>
            )}
            {end === "outdated" && (
              <Button onClick={() => window.location.reload()}>
                Neu laden
              </Button>
            )}
          </div>
        ) : lock ? (
          <p className="sr-only">
            {lock === "locked"
              ? "Diese Seite ist gesperrt."
              : "Diese Seite dürfen nur bestimmte Personen bearbeiten."}{" "}
            Du kannst sie lesen.
          </p>
        ) : isOffline && save !== "failed" ? (
          <p className="border-control rounded-box flex items-start gap-2 border p-3 text-sm">
            <Icon name="warning" className="mt-0.5 size-4" />
            <span className="min-w-0">
              {isShown
                ? "Keine Verbindung. Du kannst weiterschreiben, deine Änderungen sind auf diesem Gerät gesichert."
                : `${words.offline} Sobald die Verbindung da ist, geht es von selbst weiter.${hasOwnText ? OWN_TEXT : ""}`}
            </span>
          </p>
        ) : cannotShow ? (
          <p className="border-control rounded-box border p-3 text-sm">
            {words.cannotShow}
          </p>
        ) : null}
      </div>
      {save === "failed" && !lock && (
        <Notice tone="error">
          Dein Text ist nur in diesem Fenster und noch nicht gespeichert. Lass
          es offen, bis die Verbindung wieder da ist.
        </Notice>
      )}
      {isShown && !lock && blocks >= MANY_BLOCKS && (
        <Notice>
          {words.manyBlocks} {blocks.toLocaleString("de-DE")} von höchstens{" "}
          {MAX_BLOCKS.toLocaleString("de-DE")} Bausteinen.
        </Notice>
      )}
      {isShown && (
        <EditorArea
          doc={doc}
          presence={presence ?? undefined}
          schema={schema}
          words={words}
          limit={limit}
          files={files}
          fileStates={fileStates}
          boards={boards}
          drops={drops}
          shownBoards={shownBoards}
          bases={bases}
          apps={apps}
          // Without a connection writing goes on, but not once it is known that it cannot be stored.
          isWritable={end === null && !isPaused && !lock}
          lock={lock}
          loadTitles={loadTitles}
          findTargets={findTargets}
          previews={previews}
          mentions={mentions}
          agentMessage={words.agent}
          onChange={changed}
          onNotice={setNotice}
          onCannotShow={() => setCannotShow(true)}
        />
      )}
    </div>
  );
}
