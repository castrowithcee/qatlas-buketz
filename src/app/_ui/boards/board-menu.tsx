"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { boardPath, placeBoardsPath } from "@/lib/auth/routes";
import type { BoardPlace } from "@/lib/boards";
import type { RestoreTarget } from "@/lib/search";
import {
  boardTargetsAction,
  deleteBoardAction,
  duplicateBoardAction,
  moveBoardAction,
  previewBoardMoveAction,
  restoreBoardAction,
  type BoardMovePreview,
} from "../board-actions";
import { COPY, copyLink } from "../copy-link";
import { FormSheet } from "../form-sheet";
import { rememberOpened } from "../history/history-link";
import { Menu } from "../menu";
import { MovingFiles } from "../moving-files-note";
import { LosingReaders, NewReaders } from "../new-readers";
import { PlacePicker } from "../place-picker";
import { SYMBOL, useSymbolWindow } from "../symbol-window";
import { offerUndo } from "../undo";
import type { Tell } from "../watch";

export type MenuBoard = { id: string; name: string; version: number };

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

const undone = (
  answer: { status: string; message?: string },
  text: string,
) => ({
  ok: answer.status === "done",
  message: answer.status === "done" ? text : (answer.message ?? NO_ANSWER),
});

/**
 * The menu of a board, on its tile and beside its title. Without the right to edit it only copies
 * the link.
 */
export function BoardMenu({
  workspaceId,
  place,
  board,
  canEdit,
  isOpen = false,
  inArea = false,
  onRename,
  tell,
}: {
  workspaceId: string;
  place: BoardPlace;
  board: MenuBoard;
  canEdit: boolean;
  /** On the page of the board, which has to be left when the board goes. */
  isOpen?: boolean;
  /** Shown among the boards of the workspace, where the way stays. */
  inArea?: boolean;
  onRename: () => void;
  /** Says what came of an entry. */
  tell: Tell;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const openSymbol = useSymbolWindow();
  const [moving, setMoving] = useState(false);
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

  async function select(entry: string) {
    if (entry === "rename") return onRename();
    if (entry === SYMBOL.id) {
      return openSymbol({ kind: "board", id, name, placeId: place.id });
    }
    if (entry === "move") return setMoving(true);
    if (entry === COPY.id) {
      const said = await copyLink(boardPath(workspaceId, place, id));
      return tell(said.tone, said.text);
    }
    if (busy.current) return;
    busy.current = true;
    await (entry === "duplicate" ? duplicate() : remove());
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
                COPY,
                { id: "duplicate", label: "Duplizieren", icon: "copy" },
                { id: "move", label: "Verschieben", icon: "projects" },
                {
                  id: "remove",
                  label: "Löschen",
                  icon: "trash",
                  separated: true,
                  danger: true,
                },
              ]
            : [COPY]
        }
        onSelect={(entry) => void select(entry)}
      />
      {moving && (
        <MoveSheet
          workspaceId={workspaceId}
          place={place}
          board={board}
          onClose={() => setMoving(false)}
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
  onMoved,
}: {
  workspaceId: string;
  place: BoardPlace;
  board: MenuBoard;
  onClose: () => void;
  onMoved: (target: RestoreTarget, version: number) => void;
}) {
  const [places, setPlaces] = useState<RestoreTarget[]>();
  const [targetId, setTargetId] = useState("");
  const [shown, setShown] = useState<BoardMovePreview & { of: string }>();
  const [copyLeft, setCopyLeft] = useState(false);
  const [error, setError] = useState<string>();
  // An answer may come after another place was chosen.
  const preview = shown?.of === targetId ? shown : undefined;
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
    if (preview) {
      setError(
        "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.",
      );
    }
    setShown({ ...answer, of: target.id });
  }

  return (
    <FormSheet
      title={`„${board.name}“ verschieben`}
      submit={
        places?.length ? (preview ? "Jetzt verschieben" : "Weiter") : null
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
            <MovingFiles
              files={preview.files}
              copyLeft={copyLeft}
              onCopyLeft={setCopyLeft}
            />
          </section>
        )}
      </div>
    </FormSheet>
  );
}
