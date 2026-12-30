"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { boardPath, historyPath, placeBoardsPath } from "@/lib/auth/routes";
import type { BoardPlace } from "@/lib/boards";
import {
  boardTargetsAction,
  type BoardTarget,
  deleteBoardAction,
  duplicateBoardAction,
  moveBoardAction,
  previewBoardMoveAction,
  restoreBoardAction,
  type BoardMovePreview,
} from "../board-actions";
import { CopyInstead, type CopyOffer } from "../copy-instead";
import { COPY, copyLink } from "../copy-link";
import { ConfirmSheet } from "../confirm-sheet";
import { EmbedSheet } from "../embed/embed-sheet";
import { EMBED } from "../embed/words";
import { EndingGuestLinks } from "../ending-guest-links";
import { FormSheet } from "../form-sheet";
import { loadGuestLinksAction } from "../guest-link-actions";
import { rememberOpened } from "../history/history-link";
import { Menu, type MenuItem } from "../menu";
import { MovingFiles } from "../moving-files-note";
import { LosingReaders, NewReaders } from "../new-readers";
import { PlacePicker } from "../place-picker";
import { SYMBOL, useSymbolWindow } from "../symbol-window";
import { offerUndo } from "../undo";
import { useOwnPlaces } from "../own-places";
import { SaveTemplateSheet } from "../templates/save-sheet";
import { SAVE_TEMPLATE } from "../templates/words";
import type { Tell } from "../watch";
import { downloadBoard, type DownloadFormat } from "./board-file";
import { GuestLinksSheet } from "./guest-links-sheet";
import { ImportSheet } from "./import-board";

export type MenuBoard = { id: string; name: string; version: number };

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

const undone = (
  answer: { status: string; message?: string },
  text: string,
) => ({
  ok: answer.status === "done",
  message: answer.status === "done" ? text : (answer.message ?? NO_ANSWER),
});

const DOWNLOADS = ["excalidraw", "svg", "png"].map(
  (format, index): MenuItem => ({
    id: `download:${format}`,
    label: `Als ${index === 0 ? ".excalidraw" : format.toUpperCase()} herunterladen`,
    icon: "download",
    separated: index === 0,
  }),
);
const SHARE: MenuItem = { id: "share", label: "Teilen", icon: "share" };
const HISTORY: MenuItem = { id: "history", label: "Verlauf", icon: "history" };

/**
 * The menu of a board, on its tile and beside its title. Without the right to edit it copies the
 * link, embeds the board in a page, leads to the history and downloads.
 */
export function BoardMenu({
  workspaceId,
  place,
  board,
  canEdit,
  canShare,
  isOpen = false,
  inArea = false,
  hasHistory = false,
  onRename,
  tell,
}: {
  workspaceId: string;
  place: BoardPlace;
  board: MenuBoard;
  canEdit: boolean;
  /** Whether the account manages the place, which lets it give guests a link. */
  canShare: boolean;
  /** On the page of the board, which has to be left when the board goes. */
  isOpen?: boolean;
  /** Shown among the boards of the workspace, where the way stays. */
  inArea?: boolean;
  /** Whether the account may see the history of the place. */
  hasHistory?: boolean;
  onRename: () => void;
  /** Says what came of an entry. */
  tell: Tell;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const openSymbol = useSymbolWindow();
  const [moving, setMoving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [embedding, setEmbedding] = useState(false);
  const [saving, setSaving] = useState(false);
  const seesTemplates = useOwnPlaces().templates.has(workspaceId);
  const templateItems = canShare && seesTemplates ? [SAVE_TEMPLATE] : [];
  /** Asked before the board is deleted, because the links do not come back with it. */
  const [ending, setEnding] = useState<number>();
  const busy = useRef(false);
  const { id, name, version } = board;
  const shownAt = (lies: BoardPlace) => (inArea ? null : lies);

  async function duplicate() {
    const answer = await duplicateBoardAction(id).catch(lost);
    if (answer.status === "refused") return tell("error", answer.message);
    if (!isOpen) return tell("info", "Board dupliziert.");
    const href = boardPath(workspaceId, shownAt(place), answer.id);
    rememberOpened(href);
    router.push(href);
  }

  async function remove() {
    const answer = await deleteBoardAction(id, version).catch(lost);
    if (answer.status === "refused") return tell("error", answer.message);
    if (isOpen) router.replace(placeBoardsPath(workspaceId, shownAt(place)));
    offerUndo({
      text: `„${name}“ liegt im Papierkorb.`,
      undo: async () =>
        undone(
          await restoreBoardAction(id, answer.version).catch(lost),
          `„${name}“ ist wiederhergestellt.`,
        ),
    });
  }

  /** Only those who manage the place can know of the links, all others delete at once. */
  async function askToRemove() {
    const answer = canShare
      ? await loadGuestLinksAction(id).catch(() => null)
      : null;
    const open = answer?.state?.links.filter((link) => !link.isExpired);
    if (open?.length) setEnding(open.length);
    else await remove();
  }

  async function select(entry: string) {
    if (entry === SHARE.id) return setSharing(true);
    if (entry === SAVE_TEMPLATE.id) return setSaving(true);
    if (entry === "rename") return onRename();
    if (entry === SYMBOL.id) {
      return openSymbol({ kind: "board", id, name, placeId: place.id });
    }
    if (entry === "move") return setMoving(true);
    if (entry === EMBED.id) return setEmbedding(true);
    if (entry === "import") return setImporting(true);
    if (entry === HISTORY.id) {
      const href = historyPath(boardPath(workspaceId, shownAt(place), id));
      rememberOpened(href);
      return router.push(href);
    }
    if (entry.startsWith("download:")) {
      const format = entry.slice("download:".length) as DownloadFormat;
      const failed = await downloadBoard(board, format);
      if (failed) tell("error", failed);
      return;
    }
    if (entry === COPY.id) {
      const said = await copyLink(boardPath(workspaceId, place, id));
      return tell(said.tone, said.text);
    }
    if (busy.current) return;
    busy.current = true;
    await (entry === "duplicate" ? duplicate() : askToRemove());
    busy.current = false;
  }

  return (
    <>
      <Menu
        label={`Aktionen für ${name}`}
        look="quiet"
        icon="actions"
        className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
        items={
          canEdit
            ? [
                { id: "rename", label: "Umbenennen", icon: "edit" },
                SYMBOL,
                ...(canShare ? [SHARE] : []),
                COPY,
                { id: "duplicate", label: "Duplizieren", icon: "copy" },
                { id: "move", label: "Verschieben", icon: "projects" },
                ...templateItems,
                EMBED,
                ...(hasHistory ? [HISTORY] : []),
                { id: "import", label: "Datei einlesen", icon: "upload" },
                ...DOWNLOADS,
                {
                  id: "remove",
                  label: "Löschen",
                  icon: "trash",
                  separated: true,
                  danger: true,
                },
              ]
            : [
                ...(canShare ? [SHARE] : []),
                COPY,
                ...templateItems,
                EMBED,
                ...(hasHistory ? [HISTORY] : []),
                ...DOWNLOADS,
              ]
        }
        onSelect={(entry) => void select(entry)}
      />
      {saving && (
        <SaveTemplateSheet
          workspaceId={workspaceId}
          kind="board"
          id={id}
          title={name}
          isPersonal={place.kind === "personal"}
          onClose={() => setSaving(false)}
          onSaved={(text) => {
            setSaving(false);
            tell("info", text);
          }}
        />
      )}
      {sharing && (
        <GuestLinksSheet
          board={board}
          isReadOnly={!canEdit}
          onClose={() => setSharing(false)}
        />
      )}
      {embedding && (
        <EmbedSheet
          workspaceId={workspaceId}
          object={{ kind: "board", id, name }}
          onClose={() => setEmbedding(false)}
        />
      )}
      {ending !== undefined && (
        <ConfirmSheet
          title={`„${name}“ löschen?`}
          confirm="Löschen"
          onClose={() => setEnding(undefined)}
          onConfirm={() => {
            setEnding(undefined);
            void remove();
          }}
        >
          <div className="flex flex-col gap-2">
            <p>Das Board kommt in den Papierkorb und lässt sich zurückholen.</p>
            <EndingGuestLinks count={ending} />
          </div>
        </ConfirmSheet>
      )}
      {importing && (
        <ImportSheet
          board={board}
          onClose={() => setImporting(false)}
          onDone={() => {
            setImporting(false);
            tell("info", "Datei eingelesen.");
            router.refresh();
          }}
        />
      )}
      {moving && (
        <MoveSheet
          workspaceId={workspaceId}
          place={place}
          board={board}
          onClose={() => setMoving(false)}
          onCopied={(target) => {
            setMoving(false);
            tell("info", `„${name}“ ist nach „${target.name}“ kopiert.`);
          }}
          onMoved={(target, moved) => {
            setMoving(false);
            // The page of the board leads on to where it lies now.
            const next = boardPath(workspaceId, shownAt(target), id);
            if (isOpen && pathname !== next) {
              router.replace(next);
            }
            offerUndo({
              text: `„${name}“ liegt jetzt in „${target.name}“.`,
              undo: async () => {
                const answer = await moveBoardAction({
                  id,
                  version: moved,
                  target: { kind: place.kind, id: place.id },
                }).catch(lost);
                if (answer.status === "done" && isOpen) {
                  router.replace(boardPath(workspaceId, shownAt(place), id));
                }
                return undone(answer, `„${name}“ ist zurück.`);
              },
            });
          }}
        />
      )}
    </>
  );
}

/** Chooses another place and shows who sees the board there, before it goes. */
function MoveSheet({
  workspaceId,
  place,
  board,
  onClose,
  onCopied,
  onMoved,
}: {
  workspaceId: string;
  place: BoardPlace;
  board: MenuBoard;
  onClose: () => void;
  onCopied: (target: BoardTarget) => void;
  onMoved: (target: BoardTarget, version: number) => void;
}) {
  const [places, setPlaces] = useState<BoardTarget[]>();
  const [targetId, setTargetId] = useState("");
  const [shown, setShown] = useState<
    (BoardMovePreview | CopyOffer) & { of: string }
  >();
  const [copyLeft, setCopyLeft] = useState(false);
  const [error, setError] = useState<string>();
  // An answer may come after another place was chosen.
  const current = shown?.of === targetId ? shown : undefined;
  const preview = current?.status === "preview" ? current : undefined;
  const offer = current?.status === "copy" ? current : undefined;
  const target = places?.find(({ id }) => id === targetId);

  useEffect(() => {
    let isShown = true;
    void boardTargetsAction(workspaceId, place.id)
      .catch(lost)
      .then((answer) => {
        if (!isShown) return;
        if (answer.status === "ok") setPlaces(answer.places);
        else setError(answer.message);
      });
    return () => {
      isShown = false;
    };
  }, [workspaceId, place.id]);

  async function send() {
    if (!target) return setError("Wähle zuerst einen Ort.");
    setError(undefined);
    const to = { kind: target.kind, id: target.id };
    if (offer) {
      const answer = await duplicateBoardAction(board.id, to).catch(lost);
      return answer.status === "created"
        ? onCopied(target)
        : setError(answer.message);
    }
    const answer = await (
      preview
        ? moveBoardAction({
            id: board.id,
            version: board.version,
            target: to,
            seen: preview.seen,
            copyLeft:
              copyLeft &&
              preview.files.copyable > 0 &&
              !preview.files.isTooMuchToCopy,
          })
        : previewBoardMoveAction(board.id, to)
    ).catch(lost);
    if (answer.status === "done") return onMoved(target, answer.version);
    if (answer.status === "refused") {
      setShown(undefined);
      return setError(answer.message);
    }
    if (preview && answer.status === "preview") {
      setError(
        "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.",
      );
    }
    setShown({ ...answer, of: target.id });
  }

  return (
    <FormSheet
      title={`„${board.name}“ ${offer ? "kopieren" : "verschieben"}`}
      submit={
        places?.length
          ? offer
            ? "Kopieren"
            : preview
              ? "Jetzt verschieben"
              : "Weiter"
          : null
      }
      error={error}
      onClose={onClose}
      onSend={send}
    >
      {!places && !error && <p role="status">Wird geladen…</p>}
      {places?.length === 0 && (
        <p>
          Es gibt keinen anderen Ort in diesem Workspace, an dem du bearbeiten
          darfst.
        </p>
      )}
      {places && places.length > 0 && (
        <PlacePicker
          label="Neuer Ort"
          name="target"
          empty="Ort wählen"
          places={places}
          value={targetId}
          onChange={(id) => {
            setTargetId(id);
            setCopyLeft(false);
            setError(undefined);
          }}
        />
      )}
      <div aria-live="polite">
        {preview && target && (
          <section
            aria-label="Vorschau"
            className="border-line rounded-box flex flex-col gap-2 border p-3"
          >
            <p className="wrap-anywhere">Kommt nach „{target.name}“.</p>
            <NewReaders readers={preview.newReaders} />
            <LosingReaders readers={preview.losingReaders} />
            <EndingGuestLinks count={preview.guestLinks} />
            <MovingFiles
              files={preview.files}
              copyLeft={copyLeft}
              onCopyLeft={setCopyLeft}
            />
          </section>
        )}
        {offer && target && (
          <CopyInstead
            offer={offer}
            what="das Board mit seinen Bildern"
            name={target.name}
          />
        )}
      </div>
    </FormSheet>
  );
}
