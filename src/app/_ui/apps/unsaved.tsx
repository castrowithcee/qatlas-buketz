import {
  valueTexts,
  type Texts,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import { Button } from "../button";
import { readFieldValue } from "../field-value";
import { Notice } from "../form";
import { LostInputs } from "../own-text";
import { discardUnsent, useSaved, useUnsent } from "../use-save";
import { NOT_HERE, peopleFor, type ChangedPlace } from "./change-value";
import { useAppScene, type AppEdit } from "./data";
import { inputsOf, readInputName } from "./inputs";
import { useKnownEntry } from "./known";
import { shownField } from "./values";

type Shows = {
  place: ChangedPlace;
  /** The entry whose values are shown right now, with inputs for those that can be changed. */
  shownId: string | null;
  /** The fields that can be changed there. */
  editable: readonly string[];
  /** Shows an entry. Undefined for one that cannot be shown. */
  opens?: (entryId: string) => (() => void) | undefined;
  /** Leaves out what was entered for any other one. */
  onlyId?: string;
};

/** What was entered and is not saved, unless its input is there: with the way back to that, or else to be copied. */
export function UnsavedInputs(shows: Shows) {
  const { edit } = useAppScene().data;
  return edit && <Unsaved {...shows} edit={edit} />;
}

function Unsaved({ edit, ...shows }: Shows & { edit: AppEdit }) {
  const { place, shownId, editable, onlyId } = shows;
  const { known } = useAppScene();
  const key = inputsOf(edit, place.blockId);
  return useUnsent(key).flatMap(({ name }) => {
    const { entryId, fieldId } = readInputName(name);
    const hasInput =
      entryId === shownId &&
      editable.includes(fieldId) &&
      known.find(place.blockId, entryId)?.entry.state !== undefined;
    return hasInput || (onlyId ?? entryId) !== entryId
      ? []
      : [
          <UnsavedInput
            key={name}
            {...shows}
            {...{ inputKey: key + name, entryId, fieldId }}
          />,
        ];
  });
}

function UnsavedInput({
  place,
  shownId,
  editable,
  opens,
  inputKey,
  entryId,
  fieldId,
}: Shows & { inputKey: string; entryId: string; fieldId: string }) {
  const scene = useAppScene();
  const known = useKnownEntry(place.blockId, entryId);
  const saved = useSaved<Texts>({
    key: inputKey,
    value: {},
    version: 0,
    pinned: true,
  });
  if (!saved.unsent || saved.sending) return null;
  const field = shownField(fieldId, scene.fields);
  const canEdit =
    editable.includes(fieldId) && (!known || known.entry.state !== undefined);
  const open = canEdit && entryId !== shownId ? opens?.(entryId) : undefined;
  const title = known?.entry.name;
  const about = `„${field?.name ?? "Angabe"}“${title ? ` von „${title}“` : ""}`;
  if (open) {
    return (
      <div className="border-control bg-bg rounded-box flex flex-col items-start gap-2 border p-2">
        <Notice tone={saved.state === "failed" ? "error" : "info"}>
          {`${about}: ${saved.message ?? "Deine Eingabe ist noch nicht gespeichert."}`}
        </Notice>
        <Button onClick={open}>Eintrag öffnen</Button>
      </div>
    );
  }
  const texts = saved.value[fieldId] ?? [];
  const text = field
    ? valueTexts(
        field,
        readFieldValue(field.type, texts),
        peopleFor(scene, place, fieldId),
      ).join(", ")
    : texts.join(", ");
  const why = !canEdit
    ? NOT_HERE
    : known && "Diesen Eintrag gibt es hier nicht mehr.";
  return (
    <LostInputs
      texts={[{ label: field?.name ?? "Angabe", text }]}
      onDiscard={() => discardUnsent(inputKey)}
    >
      {`${about}: ${why ? `${why} ` : ""}Deine Eingabe ist nicht gespeichert. Kopiere sie, wenn du sie noch brauchst.`}
    </LostInputs>
  );
}
