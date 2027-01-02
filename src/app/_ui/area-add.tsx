"use client";

import { useEffect, useState } from "react";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import { openPlacesAction } from "./area-add-actions";
import { NewBoardSheet } from "./boards/area/new-board";
import { fileAction } from "./files/actions";
import { Field } from "./form";
import { FormSheet } from "./form-sheet";
import { PlacePicker, type PickedPlace } from "./place-picker";

export type AddSheetProps = {
  workspaceId: string;
  onClose: () => void;
};

const NO_ANSWER = "Das hat nicht geklappt. Bitte versuche es noch einmal.";

/** Null until they are there. */
function useOpenPlaces(workspaceId: string) {
  const [places, setPlaces] = useState<PickedPlace[] | null>(null);
  useEffect(() => {
    let isGone = false;
    openPlacesAction(workspaceId)
      .catch(() => [])
      .then((found) => {
        if (!isGone) setPlaces(found);
      });
    return () => {
      isGone = true;
    };
  }, [workspaceId]);
  return places;
}

export function AddBoardSheet({ workspaceId, onClose }: AddSheetProps) {
  const places = useOpenPlaces(workspaceId)?.flatMap(({ kind, ...place }) =>
    kind === "base" ? [] : [{ kind, ...place }],
  );
  return (
    places && (
      <NewBoardSheet
        workspaceId={workspaceId}
        places={places}
        onClose={onClose}
      />
    )
  );
}

export function AddFolderSheet({ workspaceId, onClose }: AddSheetProps) {
  const places = useOpenPlaces(workspaceId);
  const [error, setError] = useState<string>();

  async function create(form: FormData) {
    const place = places!.find(({ id }) => id === form.get("place"));
    if (!place) return setError("Wähle zuerst einen Ort.");
    setError(undefined);
    const answer = await fileAction({
      intent: "folder",
      place: { kind: place.kind, id: place.id },
      parentId: null,
      name: String(form.get("name")).trim(),
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    if (answer.status === "refused") return setError(answer.message);
    onClose();
  }

  return (
    places && (
      <FormSheet
        title="Ordner anlegen"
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
        />
        <Field
          label="Name"
          name="name"
          autoComplete="off"
          data-autofocus
          required
          maxLength={FILE_NAME_MAX_LENGTH}
        />
      </FormSheet>
    )
  );
}
