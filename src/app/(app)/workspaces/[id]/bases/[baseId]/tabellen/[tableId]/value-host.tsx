"use client";

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import { readFieldValue } from "@/app/_ui/field-value";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { OwnTexts, type OwnText } from "@/app/_ui/own-text";
import { propertyButton, propertyName, propertyRow } from "@/app/_ui/property";
import { SaveLook, RESTORED_TEXT, useRestored } from "@/app/_ui/save-state";
import { discardUnsent, useSaved, useUnsent } from "@/app/_ui/use-save";
import type { BaseEntry } from "@/lib/bases";
import { ButtonCell } from "./button-cell";
import { CellEditor, cellId, type OpenCell } from "./cell-editor";
import {
  entryName,
  isEditable,
  sameTexts,
  textsOf,
  valueTexts,
  type Texts,
} from "./entry-text";
import { addressOf, EntryValue } from "./entry-value";
import { FieldFiles } from "./field-files";
import { LinkCell } from "./link-cell";
import { FieldLinks } from "./links-sheet";
import {
  descriptionName,
  inputName,
  inputsKey,
  isCommentName,
  NEW,
  readInputName,
  useSource,
  type EntryText,
} from "./source";
import type { EntryField } from "./types";

const OpenContext = createContext<((cell: OpenCell) => void) | null>(null);

/** The window of the files of one field, with the entry as it was when it was opened. */
type OpenFiles = {
  entry: BaseEntry;
  fieldId: string;
  at: string;
  /** Of a link field, what was typed to open its window. */
  typed?: string;
};
const FilesContext = createContext<((files: OpenFiles) => void) | null>(null);

/**
 * Around the values that open their input: holds the one that is open, and says what was entered
 * and is not saved. Both outlive the rows, which come and go when the page is refreshed.
 */
export function ValueHost({
  entryId,
  isQuiet = false,
  focus,
  children,
}: {
  /** Only what was entered for this entry. */
  entryId?: string;
  /** Something above says it already. */
  isQuiet?: boolean;
  /** Puts the focus on the value with this id, by default the element that has it. */
  focus?: (id: string) => void;
  children: ReactNode;
}) {
  const { place, fields, canEdit, follow } = useSource();
  const [files, setFiles] = useState<OpenFiles | null>(null);
  const openFiles = useCallback(
    (next: OpenFiles) => {
      follow(next.entry);
      setFiles(next);
    },
    [follow],
  );
  const host = useRef<HTMLDivElement>(null);
  const [cell, setCell] = useState<OpenCell | null>(null);
  const [last, setLast] = useState<OpenCell | null>(null);
  /** Left with something that no browser tells. */
  const [unread, setUnread] = useState<OpenCell | null>(null);
  const open = useCallback((next: OpenCell) => {
    // At once, because phones open the keyboard only while the tap is handled.
    flushSync(() => {
      setCell(next);
      setLast(next);
      // Going on to another value does not take back what was said.
      setUnread((now) => (now?.at === next.at ? null : now));
    });
  }, []);
  // The id can hold the text of a group, which no selector takes as it is.
  const find = (id: string) =>
    [
      ...(host.current?.querySelectorAll<HTMLElement>("[data-cell]") ?? []),
    ].find((element) => element.dataset.cell === id);
  const unsent = useUnsent(inputsKey(place))
    .map(({ name }) => name)
    .filter((name) => {
      // They wait where they were written.
      if (isCommentName(name)) return false;
      const input = readInputName(name);
      if (cell && canEdit && name === inputName(cell.entry.id, cell.field.id)) {
        return false;
      }
      // The form of a new entry and the description of an open one show their own.
      if (input.entryId === NEW && canEdit) return false;
      if (input.fieldId === null && entryId !== undefined) return false;
      return entryId === undefined || input.entryId === entryId;
    });
  const FieldWindow =
    fields.find(({ id }) => id === files?.fieldId)?.type === "link"
      ? FieldLinks
      : FieldFiles;
  return (
    <OpenContext value={open}>
      <FilesContext value={openFiles}>
        <div ref={host} className="contents">
          {!isQuiet && (unsent.length > 0 || (unread && canEdit)) && (
            <div className="sticky top-(--top-bar) z-10 flex max-h-[40dvh] flex-col gap-2 overflow-y-auto">
              {unsent.map((name) => (
                <UnsavedInput key={name} name={name} />
              ))}
              {unread && canEdit && <UnreadInput cell={unread} />}
            </div>
          )}
          {last && <Confirmation key={`last ${last.at}`} cell={last} />}
          {children}
          {cell && canEdit && (
            <CellEditor
              key={cell.at}
              cell={cell}
              anchor={() => find(cell.at)}
              onUnread={() => setUnread(cell)}
              onClose={(done) => {
                const id = cell.at;
                setCell((now) => (now?.at === id ? null : now));
                if (done) (focus ?? ((id) => find(id)?.focus()))(id);
              }}
            />
          )}
          {files && (
            <FieldWindow
              {...files}
              onClose={() => {
                // At once, so that the window has given the focus back before it goes to the value.
                flushSync(() => setFiles(null));
                follow(null);
                (focus ?? ((id) => find(id)?.focus()))(files.at);
              }}
            />
          )}
        </div>
      </FilesContext>
    </OpenContext>
  );
}

/** Tells a screen reader that the value it left is saved after all. */
function Confirmation({ cell: { entry, field } }: { cell: OpenCell }) {
  const { place } = useSource();
  const { state } = useSaved<Texts>({
    key: inputsKey(place) + inputName(entry.id, field.id),
    value: {},
    version: 0,
    pinned: true,
  });
  const { restored } = useRestored(state === "failed", state === "confirmed");
  return (
    <p role="status" className="sr-only">
      {restored && `„${field.name}“ von „${entry.name}“: ${RESTORED_TEXT}`}
    </p>
  );
}

const unsavedBox =
  "border-control bg-bg rounded-box flex flex-col items-start gap-2 border p-2";

/** What was entered and is not saved: with the way back to it, or to copy where that has ended. */
function UnsavedInput({ name }: { name: string }) {
  const { entryId, fieldId } = readInputName(name);
  return fieldId === null ? (
    <UnsavedDescription entryId={entryId} />
  ) : (
    <UnsavedValue name={name} entryId={entryId} fieldId={fieldId} />
  );
}

/** Says why an input can only be copied by now. */
export function LostTexts({
  title,
  texts,
  onDiscard,
}: {
  /** What the entry is called. */
  title: string;
  texts: OwnText[];
  onDiscard: () => void;
}) {
  return (
    <div className={`${unsavedBox} items-stretch!`}>
      <Notice tone="error">
        {`„${title}“ kannst du hier nicht mehr ändern. Deine Eingabe ist nicht gespeichert. Kopiere sie, wenn du sie noch brauchst.`}
      </Notice>
      <OwnTexts texts={texts} />
      <Button className="self-start" onClick={onDiscard}>
        Eingabe verwerfen
      </Button>
    </div>
  );
}

/** Of an entry that is not open, which shows its own. */
function UnsavedDescription({ entryId }: { entryId: string }) {
  const { place, fields, find, people, canEdit, open } = useSource();
  const key = inputsKey(place) + descriptionName(entryId);
  const saved = useSaved<EntryText>({
    key,
    value: { text: "", revision: 0 },
    version: 0,
    pinned: true,
  });
  if (!saved.unsent || saved.sending) return null;
  const entry = find(entryId);
  const title = entry ? entryName(entry, fields, people) : "Eintrag";
  if (!canEdit) {
    return (
      <LostTexts
        title={title}
        texts={[{ label: "Beschreibung", text: saved.value.text }]}
        onDiscard={() => discardUnsent(key)}
      />
    );
  }
  return (
    <div className={unsavedBox}>
      <Notice tone={saved.state === "failed" ? "error" : "info"}>
        {`Beschreibung von „${title}“: ${saved.message ?? "Dein Text ist noch nicht gespeichert."}`}
      </Notice>
      <Button onClick={() => open(entryId)}>Eintrag öffnen</Button>
    </div>
  );
}

/** Only that there was something can be said, not what. */
function UnreadInput({ cell }: { cell: OpenCell }) {
  const { find } = useSource();
  const open = useContext(OpenContext)!;
  const { entry, field, texts } = cell;
  const now = find(entry.id);
  return (
    <div className={unsavedBox}>
      <Notice tone="error">
        {`„${field.name}“ von „${entry.name}“: Deine Eingabe war unvollständig oder ungültig. Sie ist nicht gespeichert.`}
      </Notice>
      <Button
        onClick={() =>
          open({
            ...cell,
            entry: { ...entry, version: now?.version ?? entry.version },
            texts: now ? textsOf(now.values[field.id]) : texts,
          })
        }
      >
        Eingabe öffnen
      </Button>
    </div>
  );
}

function UnsavedValue({
  name,
  entryId,
  fieldId,
}: {
  name: string;
  entryId: string;
  fieldId: string;
}) {
  const { place, fields, find, people, canEdit } = useSource();
  const open = useContext(OpenContext)!;
  const key = inputsKey(place) + name;
  const saved = useSaved<Texts>({ key, value: {}, version: 0, pinned: true });
  if (!saved.unsent || saved.sending) return null;
  const entry = find(entryId);
  const title =
    entryId === NEW
      ? "Neuer Eintrag"
      : entry
        ? entryName(entry, fields, people)
        : "Eintrag";
  const field = fields.find(({ id }) => id === fieldId);
  if (canEdit && field && isEditable(field)) {
    return (
      <div className={unsavedBox}>
        <Notice tone={saved.state === "failed" ? "error" : "info"}>
          {`„${field.name}“ von „${title}“: ${saved.message ?? "Deine Eingabe ist noch nicht gespeichert."}`}
        </Notice>
        <Button
          onClick={() =>
            open({
              entry: { id: entryId, name: title, version: entry?.version ?? 0 },
              field,
              texts: saved.base[fieldId] ?? [],
              at: cellId(entryId, fieldId),
            })
          }
        >
          Eingabe öffnen
        </Button>
      </div>
    );
  }
  const texts = Object.entries(saved.value).flatMap(([id, entered]) => {
    const of = fields.find((one) => one.id === id);
    const text = of
      ? valueTexts(of, readFieldValue(of.type, entered), people).join(", ")
      : entered.join(", ");
    return text ? [{ label: of?.name ?? "Angabe", text }] : [];
  });
  return (
    <LostTexts
      title={title}
      texts={texts}
      onDiscard={() => discardUnsent(key)}
    />
  );
}

export type Shown = {
  entry: BaseEntry;
  field: EntryField;
  /** With the name of the field beside it, instead of in a table. */
  labelled?: boolean;
  /** See cellId. */
  within?: string;
};

/** The value of a field, which opens its input for who may change it. */
export function ValueCell(shown: Shown) {
  const { canEdit, people } = useSource();
  const { entry, field, labelled, within } = shown;
  if (field.type === "file") return <FileCell {...shown} />;
  if (field.type === "link" && !field.lacks && (canEdit || labelled)) {
    return <LinkedCell {...shown} />;
  }
  if (field.type === "button") return <ButtonCell {...shown} />;
  if (canEdit && isEditable(field)) return <EditedValue {...shown} />;
  const value = (
    <EntryValue field={field} entry={entry} people={people} short={!labelled} />
  );
  return labelled ? (
    <div className={`${propertyRow} grid`}>
      <span className={propertyName}>{field.name}</span>
      <div className="min-w-0 wrap-anywhere whitespace-pre-wrap">{value}</div>
    </div>
  ) : (
    <div
      data-cell={cellId(entry.id, field.id, within)}
      className="min-h-target flex w-full items-center wrap-break-word focus-visible:-outline-offset-2"
    >
      <div className="line-clamp-2 min-w-0">{value}</div>
    </div>
  );
}

function LinkedCell(shown: Shown) {
  return <LinkCell {...shown} onOpen={useContext(FilesContext)!} />;
}

/** Opens the window of the files, for readers as well. */
function FileCell({ entry, field, labelled = false, within }: Shown) {
  const { canEdit, people } = useSource();
  const open = useContext(FilesContext)!;
  const at = cellId(entry.id, field.id, within);
  const value = (
    <EntryValue field={field} entry={entry} people={people} short={!labelled} />
  );
  const button = {
    type: "button",
    "data-cell": at,
    "data-tip": `${field.name} ${canEdit ? "ändern" : "ansehen"}`,
    "aria-description": `${field.name} ${canEdit ? "ändern" : "ansehen"}`,
    "aria-haspopup": "dialog",
    onClick: () => open({ entry, fieldId: field.id, at }),
  } as const;
  return labelled ? (
    <button
      {...button}
      className={`${propertyRow} ${propertyButton} grid w-full`}
    >
      <span className={propertyName}>{field.name} </span>
      <span className="min-w-0">{value}</span>
    </button>
  ) : (
    <button
      {...button}
      className="hover:bg-active rounded-control min-h-target -mx-1 flex w-[calc(100%+0.5rem)] shrink-0 items-center px-1 text-left focus-visible:-outline-offset-2"
    >
      {value}
    </button>
  );
}

/** A value as it is by now, also before the server has it, and what opens its input. */
export function useEdited({ entry, field, labelled = false, within }: Shown) {
  const { place, fields, people } = useSource();
  const open = useContext(OpenContext)!;
  const rendered = textsOf(entry.values[field.id]);
  const saved = useSaved<Texts>({
    key: inputsKey(place) + inputName(entry.id, field.id),
    value: { [field.id]: rendered },
    version: entry.version,
  });
  const texts = saved.value[field.id] ?? [];
  const value = sameTexts(texts, rendered)
    ? entry.values[field.id]
    : readFieldValue(field.type, texts);
  return {
    value,
    content: (
      <EntryValue
        field={field}
        entry={entry}
        value={value}
        people={people}
        short={!labelled}
      />
    ),
    mark: saved.state && <SaveLook state={saved.state} compact="always" />,
    button: {
      type: "button",
      "data-tip": `${field.name} ändern`,
      "aria-description": `${field.name} ändern`,
      "aria-haspopup": "dialog",
      onClick: () =>
        open({
          entry: {
            id: entry.id,
            name: entryName(entry, fields, people),
            version: entry.version,
          },
          field,
          texts: saved.confirmed[field.id] ?? [],
          at: cellId(entry.id, field.id, within),
        }),
    },
  } as const;
}

function EditedValue(shown: Shown) {
  const { entry, field, labelled = false, within } = shown;
  const { value, content, mark, ...edited } = useEdited(shown);
  const button = {
    ...edited.button,
    "data-cell": cellId(entry.id, field.id, within),
  };
  // A link cannot stand within a button.
  if (addressOf(field.type, value)) {
    return (
      <div
        className={
          labelled
            ? `${propertyRow} grid`
            : "flex w-full min-w-0 items-center gap-1"
        }
      >
        {labelled && <span className={propertyName}>{field.name}</span>}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span
            className={`min-w-0 flex-1 ${labelled ? "wrap-anywhere" : "line-clamp-2 wrap-break-word"}`}
          >
            {content}
          </span>
          {mark}
          <button
            {...button}
            aria-label={button["data-tip"]}
            aria-description={undefined}
            className="hover:bg-hover rounded-control min-h-target min-w-target inline-flex shrink-0 items-center justify-center"
          >
            <Icon name="edit" />
          </button>
        </div>
      </div>
    );
  }
  return labelled ? (
    <button
      {...button}
      className={`${propertyRow} ${propertyButton} grid w-full`}
    >
      {/* The space keeps the two apart in the name of the button. */}
      <span className={propertyName}>{field.name} </span>
      <span className="flex min-w-0 items-start gap-1">
        <span className="min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap">
          {content}
        </span>
        {mark}
      </span>
    </button>
  ) : (
    <button
      {...button}
      className="hover:bg-active rounded-control min-h-target -mx-1 flex w-[calc(100%+0.5rem)] shrink-0 items-center gap-1 px-1 text-left wrap-break-word focus-visible:-outline-offset-2"
    >
      <span className="line-clamp-2 min-w-0 flex-1">{content}</span>
      {mark}
    </button>
  );
}
