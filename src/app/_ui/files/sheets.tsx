"use client";

import {
  useEffect,
  useEffectEvent,
  useState,
  type ComponentProps,
} from "react";
import type { UsageSummary } from "@/lib/files";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import { Select } from "../choice";
import { Field } from "../form";
import { FormSheet } from "../form-sheet";
import { NewReaders } from "../new-readers";
import { Target } from "../page-sheets";
import { placeLabel } from "../place-names";
import type { FileAnswer } from "./actions";
import { useFileCommands } from "./commands";
import { FolderLevel } from "./folder-level";
import { placeOf, type Spot, type Subject } from "./subject";
import { USAGE_NOUNS } from "./usages";

// The sheets of the menus of files. What was entered stays through every refusal.

const PLACE_KINDS = { project: "Projekt", teamspace: "Teamspace" };

/** Which boards, pages and tasks use the files, as far as the account sees them. */
function UsageNote({ usages }: { usages: UsageSummary }) {
  const { items, total, hidden } = usages;
  const further = total - items.length;
  return (
    <>
      {items.length > 0 && (
        <ul
          aria-label="Verwendet in"
          // Can be scrolled with the keyboard.
          tabIndex={0}
          className="max-h-40 list-disc overflow-y-auto pl-5 wrap-anywhere"
        >
          {items.map(({ kind, id, title }) => (
            <li key={id}>{`${USAGE_NOUNS[kind]}: ${title}`}</li>
          ))}
        </ul>
      )}
      {further > 0 && (
        <p>{further === 1 ? "Und 1 weitere." : `Und ${further} weitere.`}</p>
      )}
      {hidden > 0 && (
        <p>
          {hidden === 1
            ? "1 Stelle siehst du nicht."
            : `${hidden} Stellen siehst du nicht.`}
        </p>
      )}
    </>
  );
}

export function FolderSheet({
  spot,
  onClose,
}: {
  spot: Spot;
  onClose: () => void;
}) {
  const { saveFolder } = useFileCommands();
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title={
        spot.folderId
          ? "Ordner anlegen"
          : `Ordner in „${spot.place.name}“ anlegen`
      }
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        const answer = await saveFolder(spot, String(form.get("name")).trim());
        if (answer.status === "refused") setError(answer.message);
      }}
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        data-autofocus
        required
        maxLength={FILE_NAME_MAX_LENGTH}
      />
    </FormSheet>
  );
}

/** Asks before a file that is in use is deleted. */
export function DeleteSheet({
  subject,
  asked,
  onClose,
}: {
  subject: Subject;
  asked: Extract<FileAnswer, { status: "usages" }>;
  onClose: () => void;
}) {
  const { remove } = useFileCommands();
  const [shown, setShown] = useState(asked);
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title={`„${subject.name}“ löschen?`}
      submit="Löschen"
      look="danger"
      error={error ?? (shown.message || undefined)}
      onClose={onClose}
      onSend={async () => {
        setError(undefined);
        const answer = await remove(subject, shown.seen);
        if (answer.status === "refused") setError(answer.message);
        if (answer.status === "usages") setShown(answer);
      }}
    >
      <div className="flex flex-col gap-2">
        <p>Die Datei wird noch verwendet und fehlt dort nach dem Löschen:</p>
        <UsageNote usages={shown.usages} />
        <p>
          {shown.until
            ? `Bis ${shown.until} liegt sie im Papierkorb und lässt sich dort zurückholen.`
            : "Im Papierkorb lässt sie sich ohne Frist zurückholen."}
        </p>
      </div>
    </FormSheet>
  );
}

type Preview = Extract<FileAnswer, { status: "preview" }>;

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? one : many}`;

function MovePreview({ preview, name }: { preview: Preview; name: string }) {
  const { files, folders, newReaders, losesAccess, usages } = preview;
  const what = [
    ...(folders > 0 ? [counted(folders, "Ordner", "Ordner")] : []),
    ...(files > 0 ? [counted(files, "Datei", "Dateien")] : []),
  ].join(" und ");
  return (
    <section
      aria-label="Vorschau"
      className="border-line rounded-box flex flex-col gap-2 border p-3"
    >
      <p className="wrap-anywhere">
        {`${what} ${files + folders === 1 ? "kommt" : "kommen"} nach „${name}“.`}
      </p>
      <NewReaders readers={newReaders} />
      {losesAccess && (
        <p>
          Wer den bisherigen Ort sieht, aber den neuen nicht, verliert den
          Zugriff.
        </p>
      )}
      {usages.total + usages.hidden > 0 && (
        <>
          <p>
            {`Bleibt verwendet in, sichtbar nur für Personen mit Zugriff auf „${name}“:`}
          </p>
          <UsageNote usages={usages} />
        </>
      )}
    </section>
  );
}

/** Chooses the place and folder, and shows what another place changes before it is confirmed. */
export function MoveSheet({
  subjects,
  onClose,
}: {
  subjects: Subject[];
  onClose: () => void;
}) {
  const { workspaceId, places, move, previewMove } = useFileCommands();
  const [first] = subjects;
  const from = placeOf(first!);
  const now = first!.folderId;
  const [placeId, setPlaceId] = useState(from.id);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [shown, setShown] = useState<{ of: string; answer: FileAnswer }>();
  const [error, setError] = useState<string>();
  const leaves = placeId !== from.id;
  const target = places.find(({ id }) => id === placeId);
  // An answer may come after another place was chosen.
  const answer = leaves && shown?.of === placeId ? shown.answer : undefined;
  const preview = answer?.status === "preview" ? answer : undefined;

  const ask = useEffectEvent(async () =>
    target ? previewMove(subjects, { place: target, folderId: null }) : null,
  );
  useEffect(() => {
    if (!leaves) return;
    let isWanted = true;
    void ask().then((next) => {
      if (isWanted && next) setShown({ of: placeId, answer: next });
    });
    return () => {
      isWanted = false;
    };
  }, [leaves, placeId]);

  return (
    <FormSheet
      title={
        subjects.length === 1
          ? `„${first!.name}“ verschieben`
          : `${subjects.length} Einträge verschieben`
      }
      submit={leaves && !preview ? null : "Verschieben"}
      error={
        error ??
        (answer?.status === "refused" ? answer.message : undefined) ??
        (preview?.message || undefined)
      }
      onClose={onClose}
      onSend={async () => {
        if (!target) return;
        setError(undefined);
        const next = await move(
          subjects,
          { place: target, folderId },
          preview?.seen,
        );
        if (next.status === "refused") setError(next.message);
        if (next.status === "preview") setShown({ of: placeId, answer: next });
      }}
    >
      <PlaceSelect
        value={placeId}
        onChange={(event) => {
          setPlaceId(event.target.value);
          setFolderId(null);
          setError(undefined);
        }}
      />
      {target && (
        <fieldset key={placeId} className="min-w-0">
          <legend className="mb-1">Ordner</legend>
          <Target
            label="Kein Ordner"
            now={!leaves && now === null}
            chosen={leaves}
            onChoose={() => setFolderId(null)}
          />
          <FolderLevel
            workspaceId={workspaceId}
            placeId={placeId}
            without={subjects.map(({ id }) => id)}
            now={leaves ? undefined : now}
            onChoose={setFolderId}
          />
        </fieldset>
      )}
      <div aria-live="polite">
        {leaves && !answer && <p>Vorschau wird geladen.</p>}
        {preview && target && (
          <MovePreview preview={preview} name={target.name} />
        )}
      </div>
    </FormSheet>
  );
}

/** Asks before something that was dropped goes where others see it. */
export function DropSheet({
  subject,
  to,
  asked,
  onClose,
}: {
  subject: Subject;
  to: Spot;
  asked: Preview;
  onClose: () => void;
}) {
  const { move } = useFileCommands();
  const [preview, setPreview] = useState(asked);
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title={`„${subject.name}“ verschieben`}
      submit="Verschieben"
      error={error ?? (preview.message || undefined)}
      onClose={onClose}
      onSend={async () => {
        setError(undefined);
        const next = await move([subject], to, preview.seen);
        if (next.status === "refused") setError(next.message);
        if (next.status === "preview") setPreview(next);
      }}
    >
      <div aria-live="polite">
        <MovePreview preview={preview} name={to.place.name} />
      </div>
    </FormSheet>
  );
}

/** Asks where files go that were dropped on a list without a place of its own. */
export function UploadSheet({
  files,
  onClose,
}: {
  files: File[];
  onClose: () => void;
}) {
  const { places, upload } = useFileCommands();
  return (
    <FormSheet
      title={
        files.length === 1
          ? `„${files[0]!.name}“ hochladen`
          : `${files.length} Dateien hochladen`
      }
      submit="Hochladen"
      error={undefined}
      onClose={onClose}
      onSend={async (form) => {
        const place = places.find(({ id }) => id === form.get("place"));
        if (place) upload(files, { place, folderId: null });
      }}
    >
      <PlaceSelect
        data-autofocus
        required
        empty={
          places.some(({ kind }) => kind === "personal")
            ? "Ort wählen"
            : "Projekt oder Teamspace wählen"
        }
      />
    </FormSheet>
  );
}

function PlaceSelect(
  select: Omit<ComponentProps<typeof Select>, "label" | "name" | "options">,
) {
  const { places } = useFileCommands();
  return (
    <Select
      label="Ort"
      name="place"
      options={places.map(({ id, kind, name }) => ({
        id,
        name:
          kind === "personal"
            ? placeLabel(kind, name)
            : `${name} (${PLACE_KINDS[kind]})`,
      }))}
      {...select}
    />
  );
}
