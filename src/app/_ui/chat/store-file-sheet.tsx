import { useEffect, useState } from "react";
import { Button } from "../button";
import { FolderLevel } from "../files/folder-level";
import { Notice } from "../form";
import { FormSheet } from "../form-sheet";
import { Target } from "../page-sheets";
import { PlacePicker } from "../place-picker";
import type { ChatFile } from "./api";
import { storePlacesAction, type StorePlace } from "./file-places-action";

/** Chooses where a copy of a file of a message goes. */
export function StoreFileSheet({
  workspaceId,
  file,
  onStore,
  onClose,
}: {
  workspaceId: string;
  file: ChatFile;
  /** Null when it is there, otherwise why not. */
  onStore: (
    place: StorePlace,
    folderId: string | null,
  ) => Promise<string | null>;
  onClose: () => void;
}) {
  /** Null: they could not be loaded. */
  const [places, setPlaces] = useState<StorePlace[] | null>();
  const [attempt, setAttempt] = useState(0);
  const [placeId, setPlaceId] = useState("");
  const [folderId, setFolderId] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let isLeft = false;
    const show = (found: StorePlace[] | null) => {
      if (!isLeft) setPlaces(found);
    };
    storePlacesAction(workspaceId).then(show, () => show(null));
    return () => {
      isLeft = true;
    };
  }, [workspaceId, attempt]);
  const place = places?.find(({ id }) => id === placeId);
  return (
    <FormSheet
      title={`„${file.name}“ in Dateien ablegen`}
      submit={places?.length ? "Ablegen" : null}
      ready={place !== undefined}
      error={error}
      onClose={onClose}
      onSend={async () => {
        if (!place) return;
        setError(undefined);
        const problem = await onStore(place, folderId);
        if (problem) setError(problem);
      }}
    >
      {places === undefined ? (
        <Notice>Orte werden geladen.</Notice>
      ) : places === null ? (
        <>
          <Notice tone="error">Die Orte konnten nicht geladen werden.</Notice>
          <Button
            className="self-start"
            onClick={() => {
              setPlaces(undefined);
              setAttempt(attempt + 1);
            }}
          >
            Erneut laden
          </Button>
        </>
      ) : places.length === 0 ? (
        <p>
          Hier gibt es kein Projekt und keinen Teamspace, in dem du bearbeiten
          darfst.
        </p>
      ) : (
        <>
          <p>
            Dort liegt danach eine Kopie. Wer den Ort sieht, sieht auch die
            Datei.
          </p>
          <PlacePicker
            label="Ort"
            name="place"
            places={places}
            empty="Ort wählen"
            value={placeId}
            onChange={(id) => {
              setPlaceId(id);
              setFolderId(null);
              setError(undefined);
            }}
          />
        </>
      )}
      {place && (
        <fieldset key={place.id} className="min-w-0">
          <legend className="mb-1">Ordner</legend>
          <Target
            label="Kein Ordner"
            now={false}
            chosen
            onChoose={() => setFolderId(null)}
          />
          <FolderLevel
            workspaceId={workspaceId}
            placeId={place.id}
            without={[]}
            now={undefined}
            onChoose={setFolderId}
          />
        </fieldset>
      )}
    </FormSheet>
  );
}
