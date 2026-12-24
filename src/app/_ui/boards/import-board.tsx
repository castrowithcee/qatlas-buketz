"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { boardPath } from "@/lib/auth/routes";
import type { BoardPlace } from "@/lib/boards";
import { loadPicture } from "../board/load-surface";
import { createBoardAction, deleteBoardAction } from "../board-actions";
import { Button } from "../button";
import { Field, Notice } from "../form";
import { FormSheet } from "../form-sheet";
import { rememberOpened } from "../history/history-link";
import {
  boardNameOf,
  readFile,
  replaceContent,
  revisionOf,
  type ReadFile,
} from "./board-file";

export const BOARD_FILE_TYPES = ".excalidraw,.json,application/json";

/**
 * Creates a board from a file, named after it. A file that is not taken leaves none behind: the
 * empty one goes to the trash again.
 */
export async function createFromFile(
  place: BoardPlace,
  file: File,
): Promise<{ id: string } | { message: string }> {
  const read = await readFile(file);
  if (!read.ok) return { message: read.message };
  const lost = () => ({ status: "refused" as const, message: NO_ANSWER });
  const created = await createBoardAction(
    { kind: place.kind, id: place.id },
    boardNameOf(file.name),
  ).catch(lost);
  if (created.status === "refused") return { message: created.message };
  // A new board has had no change of its content.
  const refused = await replaceContent(created.id, read.text, 0);
  if (refused === null) return { id: created.id };
  await deleteBoardAction(created.id, created.version).catch(lost);
  return { message: refused };
}

/** A button that asks for a file and opens the board made from it. */
export function ImportNewBoard({
  workspaceId,
  place,
}: {
  workspaceId: string;
  place: BoardPlace;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function choose({ target }: ChangeEvent<HTMLInputElement>) {
    const file = target.files?.[0];
    target.value = "";
    if (!file || busy) return;
    setBusy(true);
    setError(undefined);
    const made = await createFromFile(place, file);
    setBusy(false);
    if ("message" in made) return setError(made.message);
    const href = boardPath(workspaceId, place, made.id);
    rememberOpened(href);
    router.push(href);
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        look="quiet"
        icon="upload"
        aria-busy={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? "Wird eingelesen…" : "Board aus Datei"}
      </Button>
      <input
        ref={input}
        type="file"
        accept={BOARD_FILE_TYPES}
        aria-label="Board aus .excalidraw-Datei anlegen"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => void choose(event)}
      />
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

type Chosen = Extract<ReadFile, { ok: true }> & {
  revision: number;
  /** Null when the file cannot be drawn here. */
  picture: string | null;
};

/** Replaces the content of a board by a file, which is shown first. */
export function ImportSheet({
  board,
  onClose,
  onDone,
}: {
  board: { id: string; name: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const [chosen, setChosen] = useState<Chosen>();
  const [error, setError] = useState<string>();
  const [isReading, setReading] = useState(false);
  // An answer may come after another file was chosen.
  const latest = useRef<File>(undefined);
  const picture = chosen?.picture;
  useEffect(
    () => () => {
      if (picture) URL.revokeObjectURL(picture);
    },
    [picture],
  );

  async function choose(file: File | undefined) {
    latest.current = file;
    setChosen(undefined);
    setError(undefined);
    if (!file) return;
    setReading(true);
    const [read, at] = await Promise.all([
      readFile(file),
      revisionOf(board.id),
    ]);
    const drawn = read.ok
      ? await loadPicture()
          .then((draw) => draw(read.content, 1200))
          .catch(() => null)
      : null;
    if (latest.current !== file) return;
    setReading(false);
    if (!read.ok) return setError(read.message);
    if ("message" in at) return setError(at.message);
    setChosen({
      ...read,
      revision: at.revision,
      picture: drawn && URL.createObjectURL(drawn),
    });
  }

  async function send() {
    if (!chosen) return;
    setError(undefined);
    const refused = await replaceContent(
      board.id,
      chosen.text,
      chosen.revision,
    );
    if (refused !== null) return setError(refused);
    onDone();
  }

  return (
    <FormSheet
      title={`Datei in „${board.name}“ einlesen`}
      submit={chosen ? "Übernehmen" : null}
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <Field
        label="Datei (.excalidraw)"
        type="file"
        accept={BOARD_FILE_TYPES}
        data-autofocus
        onChange={({ target }) => void choose(target.files?.[0])}
      />
      <div aria-live="polite">
        {isReading && <p role="status">Die Datei wird gelesen…</p>}
        {chosen && (
          <section aria-label="Vorschau" className="flex flex-col gap-2">
            {chosen.picture ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={chosen.picture}
                alt="Vorschau der Datei"
                className="border-line rounded-box max-h-64 w-full border object-contain"
              />
            ) : (
              <p>Für diese Datei gibt es keine Vorschau.</p>
            )}
            <p>
              Übernehmen ersetzt den Inhalt des Boards. Der jetzige Stand bleibt
              im Verlauf erhalten.
            </p>
          </section>
        )}
      </div>
    </FormSheet>
  );
}
