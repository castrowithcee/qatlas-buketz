"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { boardPath } from "@/lib/auth/routes";
import { createBoardAction } from "../../board-actions";
import { Button } from "../../button";
import { Field } from "../../form";
import { FormSheet } from "../../form-sheet";
import { rememberOpened } from "../../history/history-link";
import { PlacePicker } from "../../place-picker";
import { BOARD_FILE_TYPES, createFromFile } from "../import-board";
import { unnamedBoards } from "../new-board";
import type { NamedPlace } from "./board-table";

/** Creates a board in a place that is chosen first, and opens it among the boards. */
export function NewAreaBoard({
  workspaceId,
  places,
  label = "Board",
  compact,
}: {
  workspaceId: string;
  /** Those that take a board from the account. */
  places: NamedPlace[];
  label?: string;
  /** A phone shows the sign alone. */
  compact?: boolean;
}) {
  const [isAsking, setAsking] = useState(false);
  return (
    <>
      <Button
        look="primary"
        icon="plus"
        compact={compact}
        label={compact ? "Board anlegen" : undefined}
        aria-haspopup="dialog"
        onClick={() => setAsking(true)}
      >
        {label}
      </Button>
      {isAsking && (
        <NewBoardSheet
          workspaceId={workspaceId}
          places={places}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

export function NewBoardSheet({
  workspaceId,
  places,
  onClose,
}: {
  workspaceId: string;
  places: NamedPlace[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string>();

  async function create(form: FormData) {
    const place = places.find(({ id }) => id === form.get("place"));
    if (!place) return setError("Wähle zuerst einen Ort.");
    setError(undefined);
    const file = form.get("file");
    let id: string;
    if (file instanceof File && file.name !== "") {
      const made = await createFromFile(place, file);
      if ("message" in made) return setError(made.message);
      id = made.id;
    } else {
      const answer = await createBoardAction({
        kind: place.kind,
        id: place.id,
      }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
      if (answer.status === "refused") return setError(answer.message);
      unnamedBoards.add(answer.id);
      id = answer.id;
    }
    const href = boardPath(workspaceId, null, id);
    rememberOpened(href);
    onClose();
    router.push(href);
  }

  return (
    <FormSheet
      title="Board anlegen"
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={create}
    >
      <PlacePicker
        label="Ort"
        name="place"
        empty="Ort wählen"
        places={places}
        defaultValue={places.length === 1 ? places[0]!.id : ""}
        autoFocus
      />
      <Field
        label="Aus einer .excalidraw-Datei (freiwillig)"
        type="file"
        name="file"
        accept={BOARD_FILE_TYPES}
      />
    </FormSheet>
  );
}
