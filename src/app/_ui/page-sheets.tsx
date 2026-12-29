"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PagePlace } from "@/lib/pages";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { Button } from "./button";
import { Select } from "./choice";
import { CopyInstead } from "./copy-instead";
import { EndingSharesNote } from "./ending-shares";
import { Field } from "./form";
import { FormSheet } from "./form-sheet";
import { Icon } from "./icons";
import { MovingFiles } from "./moving-files-note";
import { HistoryReaders, LosingReaders } from "./new-readers";
import { useOwnPlaces } from "./own-places";
import type { PageAnswer } from "./page-actions";
import { PublicChangeNote } from "./public-change-note";
import type { SheetProps } from "./page-commands";
import { LevelRest, useLevel } from "./page-level";
import { INDENTED, INDENTED_LEVELS, type TreePage } from "./page-tree-part";
import { reloadPlace } from "./page-tree-store";
import { PlacePicker } from "./place-picker";
import { Sign } from "./symbol";

/** The sheets of the page menu. What was entered stays through every refusal. */

/** What a sheet asks for when it opens; undefined until then. */
function useAsked({ send, page }: SheetProps, intent: string) {
  const [answer, setAnswer] = useState<PageAnswer>();
  const ask = useRef(() => send(intent, page));
  useEffect(() => {
    let current = true;
    void ask.current().then((result) => current && setAnswer(result));
    return () => {
      current = false;
    };
  }, []);
  return answer;
}

/** Also for a shared page, whose title has a version of its own. */
export function RenameSheet({
  page,
  send,
  onDone,
  onClose,
}: Pick<SheetProps, "page" | "onClose"> & {
  send: (
    intent: "rename",
    page: { id: string; version: number },
    fields: { title: string },
  ) => Promise<
    | PageAnswer
    | { status: "refused"; message: string; now?: { version: number } }
  >;
  onDone: (answer: Extract<PageAnswer, { status: "done" }>) => void;
}) {
  const [version, setVersion] = useState(page.version);
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title="Seite umbenennen"
      submit="Speichern"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        const answer = await send(
          "rename",
          { id: page.id, version },
          { title: String(form.get("title")) },
        );
        if (answer.status === "done") return onDone(answer);
        setError(answer.message);
        if ("now" in answer && answer.now) setVersion(answer.now.version);
      }}
    >
      <Field
        label="Titel"
        name="title"
        defaultValue={page.title}
        autoComplete="off"
        data-autofocus
        required
        maxLength={PAGE_TITLE_MAX_LENGTH}
      />
    </FormSheet>
  );
}

/** Asks before subpages are deleted along. */
export function DeleteSheet({
  page,
  deletion,
  send,
  onDone,
  onClose,
}: SheetProps) {
  const [asked, setAsked] = useState(deletion!);
  const [version, setVersion] = useState(page.version);
  const [error, setError] = useState<string>();
  const { subpages, until } = asked;
  return (
    <FormSheet
      title={`„${page.title}“ löschen?`}
      submit="Löschen"
      look="danger"
      error={error}
      onClose={onClose}
      onSend={async () => {
        const answer = await send(
          "remove",
          { id: page.id, version },
          { subpages: String(subpages) },
        );
        if (answer.status === "done") return onDone(answer);
        setError(answer.message);
        if ("now" in answer && answer.now) setVersion(answer.now.version);
        if (answer.status === "deletion") setAsked(answer);
      }}
    >
      <p>
        {subpages > 0 &&
          (subpages === 1
            ? "1 Unterseite geht mit. "
            : `${subpages} Unterseiten gehen mit. `)}
        {until
          ? `Bis ${until} liegt alles im Papierkorb und lässt sich dort zurückholen.`
          : "Im Papierkorb lässt sich alles ohne Frist zurückholen."}
      </p>
    </FormSheet>
  );
}

export function TypeSheet(props: SheetProps) {
  const { page, send, onDone, onClose } = props;
  const asked = useAsked(props, "types");
  const [version, setVersion] = useState<number>();
  const [error, setError] = useState<string>();
  const known = asked?.status === "types" ? asked : null;
  return (
    <FormSheet
      title="Typ ändern"
      submit={known && "Speichern"}
      error={error ?? (asked?.status === "refused" ? asked.message : undefined)}
      onClose={onClose}
      onSend={async (form) => {
        const answer = await send(
          "retype",
          { id: page.id, version: version ?? known!.page.version },
          { type: String(form.get("type")) },
        );
        if (answer.status === "done") return onDone(answer);
        setError(answer.message);
        if ("now" in answer && answer.now) setVersion(answer.now.version);
      }}
    >
      {!asked && <p role="status">Wird geladen…</p>}
      {known && (
        <Select
          label={`Typ von „${page.title}“`}
          name="type"
          options={known.types}
          defaultValue={known.page.type ?? undefined}
        />
      )}
    </FormSheet>
  );
}

export function ParentSheet({
  place,
  page,
  parent,
  send,
  onDone,
  onClose,
}: SheetProps) {
  const [version, setVersion] = useState(page.version);
  const [error, setError] = useState<string>();
  // The way to the chosen page, itself last; none for the top level.
  const [way, setWay] = useState<string[]>([]);
  return (
    <FormSheet
      title={`„${page.title}“ umhängen`}
      submit="Umhängen"
      error={error}
      onClose={onClose}
      onSend={async () => {
        const answer = await send(
          "move",
          { id: page.id, version },
          { parentId: way.at(-1) ?? "" },
        );
        if (answer.status === "done") return onDone(answer, { parents: way });
        setError(answer.message);
        if ("now" in answer && answer.now) setVersion(answer.now.version);
        reloadPlace(place.id);
      }}
    >
      <fieldset className="min-w-0">
        <legend className="mb-1">
          Die Seite und ihre Unterseiten liegen danach am Ende von:
        </legend>
        <Target
          label="Oberste Ebene"
          now={parent === null}
          onChoose={() => setWay([])}
        />
        <TargetLevel
          place={place}
          moved={page.id}
          now={parent?.id ?? null}
          above={[]}
          onChoose={setWay}
        />
      </fieldset>
    </FormSheet>
  );
}

export function Target({
  label,
  now,
  chosen,
  required = true,
  sign,
  onChoose,
}: {
  label: string;
  /** Before the label, decorative. */
  sign?: ReactNode;
  /** The page lies there already. */
  now: boolean;
  /** Chosen from the start. */
  chosen?: boolean;
  required?: boolean;
  onChoose: () => void;
}) {
  return (
    <label className="min-h-target rounded-control has-checked:bg-active has-focus-visible:outline-accent flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1 has-checked:font-semibold has-focus-visible:outline-2">
      <input
        type="radio"
        name="target"
        required={required}
        defaultChecked={chosen}
        disabled={now}
        onChange={onChoose}
        className="accent-accent size-4 min-h-0 min-w-0 shrink-0"
      />
      {sign}
      <span className="min-w-0 wrap-anywhere">
        {label}
        {now && <span className="text-muted"> (liegt jetzt hier)</span>}
      </span>
    </label>
  );
}

/** The pages of a level as targets, without the moved one and so without all below it. */
export function TargetLevel({
  place,
  moved,
  now,
  above,
  chosen,
  required,
  onChoose,
}: {
  place: PagePlace;
  moved: string;
  now: string | null;
  chosen?: string | null;
  required?: boolean;
  above: TreePage[];
  onChoose: (way: string[]) => void;
}) {
  const parent = above.at(-1) ?? null;
  const level = useLevel(place, parent?.id ?? null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  const items = level.items.filter(({ id }) => id !== moved);
  return (
    <div
      className={
        above.length > 0 && above.length <= INDENTED_LEVELS ? INDENTED : ""
      }
    >
      <ul aria-label={parent ? `Unterseiten von ${parent.title}` : "Seiten"}>
        {items.map((page) => {
          const way = [...above, page];
          return (
            <li key={page.id}>
              <div className="flex items-center">
                {page.hasChildren ? (
                  <Button
                    look="quiet"
                    aria-expanded={open.has(page.id)}
                    aria-label={`Unterseiten von ${page.title}`}
                    onClick={() => toggle(page.id)}
                    className="shrink-0"
                  >
                    <Icon
                      name="chevron"
                      className={`size-3 ${open.has(page.id) ? "" : "-rotate-90"}`}
                    />
                  </Button>
                ) : (
                  <span className="w-target shrink-0" />
                )}
                <Target
                  label={page.title}
                  sign={
                    <Sign
                      kind="page"
                      id={page.id}
                      symbol={page.symbol}
                      icon="file"
                    />
                  }
                  now={page.id === now}
                  chosen={page.id === chosen}
                  required={required}
                  onChoose={() => onChoose(way.map(({ id }) => id))}
                />
              </div>
              {page.hasChildren && open.has(page.id) && (
                <TargetLevel
                  place={place}
                  moved={moved}
                  now={now}
                  chosen={chosen}
                  required={required}
                  above={way}
                  onChoose={onChoose}
                />
              )}
            </li>
          );
        })}
      </ul>
      <LevelRest
        id={parent?.id ?? place.id}
        level={{ ...level, items }}
        parent={parent}
      />
    </div>
  );
}

/** To another place; with team to a place of the team only, as handing the page over. */
export function PlaceSheet({
  team,
  ...props
}: SheetProps & { team?: boolean }) {
  const { page, send, onDone, onClose } = props;
  const { personal } = useOwnPlaces();
  const asked = useAsked(props, "places");
  const [targetId, setTargetId] = useState("");
  const [shown, setShown] = useState<
    | (Extract<PageAnswer, { status: "preview" | "copy" }> & { of: string })
    | null
  >(null);
  // An answer may come after another place was chosen.
  const current = shown?.of === targetId ? shown : null;
  const preview = current?.status === "preview" ? current : null;
  const offer = current?.status === "copy" ? current : null;
  const [copyLeft, setCopyLeft] = useState(false);
  const [error, setError] = useState<string>();
  const found = asked?.status === "places" ? asked.places : null;
  const places =
    found && team
      ? found.filter(({ id, kind }) => kind !== "personal" && !personal.has(id))
      : found;
  const target = places?.find(({ id }) => id === targetId);
  return (
    <FormSheet
      title={`„${page.title}“ ${offer ? "kopieren" : team ? "ans Team übergeben" : "verschieben"}`}
      submit={
        places?.length
          ? offer
            ? "Kopieren"
            : preview
              ? team
                ? "Übergeben"
                : "Jetzt verschieben"
              : "Weiter"
          : null
      }
      error={
        error ??
        (preview?.message ||
          (asked?.status === "refused" ? asked.message : undefined))
      }
      onClose={onClose}
      onSend={async () => {
        if (!target) return setError("Wähle zuerst einen Ort.");
        setError(undefined);
        const answer = await send(
          offer ? "copy" : preview ? "relocate" : "preview",
          { id: page.id, version: preview?.version ?? page.version },
          {
            targetId,
            ...(preview && { seen: preview.seen }),
            ...(preview && copyLeft && canCopy(preview) && { copyLeft: "on" }),
          },
        );
        if (answer.status === "done") {
          return onDone(answer, { place: target, parents: [] });
        }
        if (answer.status === "preview" || answer.status === "copy") {
          return setShown({ ...answer, of: targetId });
        }
        setShown(null);
        setError(answer.message);
      }}
    >
      {!asked && <p role="status">Wird geladen…</p>}
      {places?.length === 0 && (
        <p>
          {team
            ? "Es gibt keinen Teamspace und kein Projekt des Teams, in dem du bearbeiten darfst."
            : "Es gibt keinen anderen Ort in diesem Workspace, an dem du bearbeiten darfst."}
        </p>
      )}
      {places && places.length > 0 && (
        <PlacePicker
          label={team ? "Teamspace oder Projekt" : "Neuer Ort"}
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
          <MovePreview
            preview={preview}
            team={team}
            name={target.name}
            copyLeft={copyLeft}
            onCopyLeft={setCopyLeft}
          />
        )}
        {offer && target && (
          <CopyInstead offer={offer} what={PAGE_COPY} name={target.name} />
        )}
      </div>
    </FormSheet>
  );
}

const PAGE_COPY =
  "die Seite mit allen Unterseiten und den Dateien, die sie zeigen,";

export function TeamSheet(props: SheetProps) {
  return <PlaceSheet {...props} team />;
}

type Preview = Pick<
  Extract<PageAnswer, { status: "preview" }>,
  | "pages"
  | "newReaders"
  | "losingReaders"
  | "newHistoryReaders"
  | "files"
  | "endingShares"
  | "publicChange"
>;

/** Whether the choice is still offered after the preview has changed. */
const canCopy = ({ files }: Preview) =>
  files.copyable > 0 && !files.isTooMuchToCopy;

export function MovePreview({
  preview: {
    pages,
    newReaders,
    losingReaders,
    newHistoryReaders,
    files,
    endingShares,
    publicChange,
  },
  name,
  team = false,
  selected = 1,
  ...choice
}: {
  preview: Preview;
  team?: boolean;
  /** How many pages were chosen. */
  selected?: number;
  /** Of the target. */
  name: string;
  copyLeft: boolean;
  onCopyLeft: (copyLeft: boolean) => void;
}) {
  return (
    <section
      aria-label="Vorschau"
      className="border-line rounded-box flex flex-col gap-2 border p-3"
    >
      <p className="wrap-anywhere">
        {pages === 1
          ? `1 Seite kommt nach „${name}“.`
          : selected > 1
            ? `${pages} Seiten kommen nach „${name}“, Unterseiten mitgezählt.`
            : `${pages} Seiten kommen nach „${name}“: diese Seite und ${pages === 2 ? "1 Unterseite" : `${pages - 1} Unterseiten`}.`}
      </p>
      {newReaders.length === 0 ? (
        <p>Niemand bekommt dadurch neu Zugriff.</p>
      ) : (
        <>
          <p>Diese Personen bekommen dadurch Zugriff:</p>
          <ul
            aria-label="Bekommen Zugriff"
            className="list-disc pl-5 wrap-anywhere"
          >
            {newReaders.map((reader) => (
              <li key={reader.id}>
                {reader.name} ({reader.roleName})
                {reader.external && <strong> Extern</strong>}
              </li>
            ))}
          </ul>
        </>
      )}
      {(losingReaders.length > 0 || endingShares.total === 0) && (
        <LosingReaders readers={losingReaders} />
      )}
      {(team || newHistoryReaders.length > 0) && (
        <HistoryReaders readers={newHistoryReaders} />
      )}
      <EndingSharesNote {...endingShares} />
      <PublicChangeNote {...publicChange} />
      <MovingFiles files={files} {...choice} />
    </section>
  );
}

/** Asks before a page that was dropped into another place moves there. */
export function DropSheet({ page, drop, send, onDone, onClose }: SheetProps) {
  const { target, parents, fields } = drop!;
  const [shown, setShown] = useState(drop!.preview);
  const preview = shown.status === "preview" ? shown : null;
  const [copyLeft, setCopyLeft] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title={`„${page.title}“ ${preview ? "verschieben" : "kopieren"}`}
      submit={preview ? "Jetzt verschieben" : "Kopieren"}
      error={error ?? (shown.message || undefined)}
      onClose={onClose}
      onSend={async () => {
        setError(undefined);
        const answer = await send(
          preview ? "relocate" : "copy",
          { id: page.id, version: preview?.version ?? page.version },
          {
            ...fields,
            targetId: target.id,
            ...(preview && { seen: preview.seen }),
            ...(preview && copyLeft && canCopy(preview) && { copyLeft: "on" }),
          },
        );
        if (answer.status === "done") {
          return onDone(answer, { place: target, parents });
        }
        if (answer.status === "preview" || answer.status === "copy") {
          return setShown(answer);
        }
        setError(answer.message);
      }}
    >
      <div aria-live="polite">
        {shown.status === "preview" ? (
          <MovePreview
            preview={shown}
            name={target.name}
            copyLeft={copyLeft}
            onCopyLeft={setCopyLeft}
          />
        ) : (
          <CopyInstead offer={shown} what={PAGE_COPY} name={target.name} />
        )}
      </div>
    </FormSheet>
  );
}
