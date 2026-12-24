"use client";

import {
  startTransition,
  useActionState,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import { Check, Select } from "@/app/_ui/choice";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { Target, TargetLevel } from "@/app/_ui/page-sheets";
import type { PagePlace } from "@/lib/pages";
import {
  discardAction,
  executeAction,
  mappingAction,
  retryAction,
  type ImportAnswer,
} from "./actions";

/** What every form of an import sends along. */
export type JobRef = {
  workspaceId: string;
  place: PagePlace;
  importId: string;
  version: number;
  /** The address of the import without filter and page. */
  path: string;
};

const Hidden = ({ workspaceId, place, importId, version }: JobRef) => (
  <>
    <input type="hidden" name="workspaceId" value={workspaceId} />
    <input type="hidden" name="kind" value={place.kind} />
    <input type="hidden" name="placeId" value={place.id} />
    <input type="hidden" name="importId" value={importId} />
    <input type="hidden" name="version" value={version} />
  </>
);

type Action = (previous: ImportAnswer, form: FormData) => Promise<ImportAnswer>;

/** Sent by hand: React resets a form after its action, what was chosen included. */
function useSent(action: Action) {
  const [state, send, pending] = useActionState(action, null);
  return {
    pending,
    action: send,
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const { submitter } = event.nativeEvent as SubmitEvent;
      const data = new FormData(event.currentTarget, submitter);
      startTransition(() => send(data));
    },
    state,
  };
}

function Answer({ state, path }: { state: ImportAnswer; path: string }) {
  if (!state) return null;
  return (
    <>
      <Notice tone={state.tone}>{state.message}</Notice>
      {state.tone === "error" && (
        <a
          href={path}
          className="min-h-target flex items-center self-start text-sm underline"
        >
          Seite neu laden
        </a>
      )}
    </>
  );
}

export function RetryForm({
  step,
  label,
  ...job
}: JobRef & { step: "reading" | "preview"; label: string }) {
  const { action, pending, onSubmit, state } = useSent(retryAction);
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-2">
      <Hidden {...job} />
      <input type="hidden" name="step" value={step} />
      <Answer state={state} path={job.path} />
      <SubmitButton busy={pending}>{label}</SubmitButton>
    </form>
  );
}

export function DiscardForm(job: JobRef) {
  const { action, pending, onSubmit, state } = useSent(discardAction);
  return (
    <details>
      <summary className="min-h-target flex items-center text-sm underline">
        Import verwerfen
      </summary>
      <form action={action} onSubmit={onSubmit} className="flex flex-col gap-2">
        <Hidden {...job} />
        <p className="text-muted text-sm">
          Die hochgeladenen Daten werden gelöscht. Schon angelegte Seiten und
          Dateien bleiben.
        </p>
        <Answer state={state} path={job.path} />
        <Button
          type="submit"
          look="danger"
          disabled={pending}
          className="self-start text-sm"
        >
          Verwerfen
        </Button>
      </form>
    </details>
  );
}

export function ResumeForm(job: JobRef) {
  const { action, pending, onSubmit, state } = useSent(executeAction);
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-2">
      <Hidden {...job} />
      <Answer state={state} path={job.path} />
      <SubmitButton busy={pending}>Import fortsetzen</SubmitButton>
    </form>
  );
}

export type TypeRow = {
  source: string;
  target: string | null;
  decided: boolean;
  pages: number;
};

/** The page to import under, chosen with the same tree as when a page is moved. */
function ParentPicker({
  place,
  parent,
}: {
  place: PagePlace;
  parent: { id: string; title: string } | null;
}) {
  const [chosen, setChosen] = useState(parent?.id ?? null);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <input type="hidden" name="parentId" value={chosen ?? ""} />
      <p className="wrap-anywhere">
        {chosen !== (parent?.id ?? null)
          ? "Du hast eine andere Oberseite gewählt. Sie gilt nach dem Speichern."
          : parent
            ? `Der Import liegt unter „${parent.title}“.`
            : "Der Import liegt auf der obersten Ebene."}
      </p>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="min-h-target flex items-center underline">
          Oberseite wählen
        </summary>
        {open && (
          <fieldset className="min-w-0">
            <legend className="sr-only">Oberseite im Ziel</legend>
            <Target
              label="Oberste Ebene"
              now={false}
              chosen={chosen === null}
              required={false}
              onChoose={() => setChosen(null)}
            />
            <TargetLevel
              place={place}
              moved=""
              now={null}
              chosen={chosen}
              required={false}
              above={[]}
              onChoose={(way) => setChosen(way.at(-1) ?? null)}
            />
          </fieldset>
        )}
      </details>
    </div>
  );
}

export function MappingForm({
  types,
  pageTypes,
  defaultType,
  parent,
  keepOriginals,
  isArchive,
  ...job
}: JobRef & {
  types: TypeRow[];
  pageTypes: { id: string; name: string }[];
  defaultType: string | null;
  parent: { id: string; title: string } | null;
  keepOriginals: boolean;
  /** An archive of pages holds no Markdown files to keep. */
  isArchive: boolean;
}) {
  const { action, pending, onSubmit, state } = useSent(mappingAction);
  const active = (id: string | null) =>
    pageTypes.some((type) => type.id === id) ? id! : "";
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-4">
      <Hidden {...job} />
      {types.length > 0 && (
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="mb-1 text-sm font-semibold">
            Seitentypen der Quelle
          </legend>
          {types.map((row, n) => (
            <div key={row.source} className="flex min-w-0 flex-col gap-1">
              <input type="hidden" name={`source.${n}`} value={row.source} />
              <input
                type="hidden"
                name={`initial.${n}`}
                value={active(row.target)}
              />
              <Select
                label={`Typ „${row.source}“`}
                name={`target.${n}`}
                empty="Wie Seiten ohne Angabe"
                defaultValue={active(row.target)}
                options={pageTypes}
                aria-describedby={`type-note-${n}`}
              />
              <p id={`type-note-${n}`} className="text-muted text-sm">
                Seiten: {row.pages}
                {!row.decided && active(row.target) && ", Vorschlag"}
              </p>
            </div>
          ))}
        </fieldset>
      )}
      <Select
        label="Seitentyp für Seiten ohne Angabe"
        name="defaultType"
        empty="Erster Seitentyp des Workspace"
        defaultValue={active(defaultType)}
        options={pageTypes}
      />
      <ParentPicker place={job.place} parent={parent} />
      {!isArchive && (
        <Check name="keepOriginals" defaultChecked={keepOriginals}>
          Die unveränderten Markdown-Dateien zusätzlich in der Dateiablage
          ablegen
        </Check>
      )}
      <Answer state={state} path={job.path} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          name="intent"
          value="save"
          disabled={pending}
          className="text-sm"
        >
          Zuordnung speichern
        </Button>
        <Button
          type="submit"
          name="intent"
          value="preview"
          look="primary"
          disabled={pending}
          className="text-sm"
        >
          Vorschau anfordern
        </Button>
      </div>
    </form>
  );
}

export type PreviewRow = {
  number: number;
  title: string;
  /** Differs from what is there, so that it can be overwritten. */
  different: boolean;
  /** 0 at the top of the import. */
  depth: number;
  children: ReactNode;
};

const INDENT = ["", "ml-[12px]", "ml-[24px]", "ml-[36px]", "ml-[48px]"];

/** The preview with the choice of what to overwrite, kept while paging and filtering. */
export function ExecuteForm({
  rows,
  canOverwrite,
  different,
  isArchived,
  children,
  ...job
}: JobRef & {
  rows: PreviewRow[];
  canOverwrite: boolean;
  /** Entries that differ, in the whole preview. */
  different: number;
  isArchived: boolean;
  /** Below the list, for paging. */
  children?: ReactNode;
}) {
  const { action, pending, onSubmit, state } = useSent(executeAction);
  const [choice, setChoice] = useState({
    version: job.version,
    numbers: new Set<number>(),
    all: false,
    dropped: false,
  });
  // Another version is another preview: what was chosen before means nothing there.
  if (choice.version !== job.version) {
    setChoice({
      version: job.version,
      numbers: new Set(),
      all: false,
      dropped: choice.all || choice.numbers.size > 0,
    });
  }
  const { numbers, all } = choice;
  const onPage = new Set(rows.map((row) => row.number));
  const chosen = all ? different : numbers.size;
  const toggle = (number: number, checked: boolean) =>
    setChoice((current) => {
      const next = new Set(current.numbers);
      if (checked) next.add(number);
      else next.delete(number);
      return { ...current, numbers: next, dropped: false };
    });

  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-3">
      <Hidden {...job} />
      {!all &&
        [...numbers]
          .filter((number) => !onPage.has(number))
          .map((number) => (
            <input key={number} type="hidden" name="chosen" value={number} />
          ))}
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li
            key={row.number}
            className={`border-control rounded-box flex min-w-0 flex-col gap-2 border p-3 text-sm ${INDENT[Math.min(row.depth, 4)]}`}
          >
            {row.children}
            {canOverwrite && row.different && (
              <Check
                name="chosen"
                value={row.number}
                checked={all || numbers.has(row.number)}
                disabled={all}
                onChange={(event) => toggle(row.number, event.target.checked)}
              >
                <span className="sr-only">{row.title}: </span>
                Überschreiben
              </Check>
            )}
          </li>
        ))}
      </ul>
      {children}
      {choice.dropped && (
        <Notice>
          Die Vorschau wurde neu berechnet. Deine Auswahl ist aufgehoben.
        </Notice>
      )}
      {different > 0 &&
        (canOverwrite ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-semibold">Überschreiben</legend>
            <p className="text-sm">
              Überschreiben ersetzt, was in Buketz steht, auch Änderungen von
              dort. Der bisherige Stand bleibt als Version erhalten.
            </p>
            <Check
              name="all"
              checked={all}
              onChange={(event) =>
                setChoice((current) => ({
                  ...current,
                  all: event.target.checked,
                  dropped: false,
                }))
              }
            >
              Alle abweichenden Seiten und Dateien überschreiben ({different})
            </Check>
            <p role="status" className="text-muted text-sm">
              {chosen === 0
                ? "Nichts gewählt. Abweichendes bleibt unverändert."
                : `Zum Überschreiben gewählt: ${chosen} von ${different}.`}
            </p>
          </fieldset>
        ) : (
          <p className="text-sm">
            Ob Abweichendes überschrieben wird, entscheidet, wer diesen Ort
            verwaltet. Dein Import lässt es unverändert.
          </p>
        ))}
      <Answer state={state} path={job.path} />
      {isArchived ? (
        <Notice tone="error">
          Dieser Ort ist archiviert. Der Import lässt sich nicht starten.
        </Notice>
      ) : (
        <SubmitButton busy={pending}>Import starten</SubmitButton>
      )}
    </form>
  );
}
