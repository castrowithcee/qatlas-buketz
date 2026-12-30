"use client";

import {
  useEffect,
  useRef,
  useState,
  startTransition,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import { Check, Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { useOverwriteChoice, useSent } from "@/app/_ui/page-import/sent";
import type { PeopleChoice } from "@/app/_ui/people-search";
import {
  applyTargetAction,
  columnsAction,
  discardAction,
  executeAction,
  mappingAction,
  retryAction,
  type BaseImportAnswer,
} from "../actions";

/** What every form of an import sends along. */
export type JobRef = {
  workspaceId: string;
  baseId: string;
  importId: string;
  version: number;
  /** The address of the import without filter and page. */
  path: string;
};

const Hidden = ({ workspaceId, baseId, importId, version }: JobRef) => (
  <>
    <input type="hidden" name="workspaceId" value={workspaceId} />
    <input type="hidden" name="baseId" value={baseId} />
    <input type="hidden" name="importId" value={importId} />
    <input type="hidden" name="version" value={version} />
  </>
);

function Answer({ state, path }: { state: BaseImportAnswer; path: string }) {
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
          Die hochgeladene Datei wird gelöscht. Schon angelegte Tabellen und
          Einträge bleiben.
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
      <input type="hidden" name="resume" value="1" />
      <Answer state={state} path={job.path} />
      <SubmitButton busy={pending}>Import fortsetzen</SubmitButton>
    </form>
  );
}

/** Sends the CSV table where it was chosen to go, once, as soon as the file is read. */
export function ApplyTarget({
  source,
  target,
  ...job
}: JobRef & { source: string; target: string }) {
  const { action, state } = useSent(applyTargetAction);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const data = new FormData();
    for (const [name, value] of Object.entries({
      workspaceId: job.workspaceId,
      baseId: job.baseId,
      importId: job.importId,
      version: String(job.version),
      source,
      target,
    })) {
      data.set(name, value);
    }
    startTransition(() => action(data));
  }, [action, job, source, target]);
  return <Answer state={state} path={job.path} />;
}

export type ColumnRow = {
  column: number;
  header: string;
  examples: string[];
  use: "field" | "originId" | "description" | "skip";
  name: string;
  type: string;
  /** Of a number, as it was suggested. */
  format: string;
};

export function ColumnsForm({
  columns,
  reading,
  tables,
  target,
  types,
  ...job
}: JobRef & {
  columns: ColumnRow[];
  reading: {
    delimiter: string;
    decimalSeparator: string;
    slashDates: string;
    listSeparator: string;
    tableName: string;
    rows: number;
  };
  tables: { id: string; name: string }[];
  /** "" for what the import finds out, "neu", or a table. */
  target: string;
  types: { id: string; name: string }[];
}) {
  const { action, pending, onSubmit, state } = useSent(columnsAction);
  const [hasId, setHasId] = useState(columns.some((c) => c.use === "originId"));
  return (
    <form
      action={action}
      onSubmit={onSubmit}
      onChange={(event) => {
        const form = event.currentTarget;
        setHasId(
          columns.some(
            (_, n) =>
              (form.elements.namedItem(`use.${n}`) as HTMLSelectElement)
                .value === "originId",
          ),
        );
      }}
      aria-label="Spalten der CSV-Datei"
      className="flex flex-col gap-4"
    >
      <Hidden {...job} />
      <p className="text-muted text-sm">
        Die erste Zeile gilt als Kopfzeile. Datenzeilen: {reading.rows}.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Trennzeichen"
          name="delimiter"
          defaultValue={reading.delimiter}
          options={[
            { id: ",", name: "Komma" },
            { id: ";", name: "Semikolon" },
            { id: "\t", name: "Tabulator" },
          ]}
        />
        <div className="flex items-end">
          <Button
            type="submit"
            name="intent"
            value="detect"
            disabled={pending}
            className="text-sm"
          >
            Mit diesem Trennzeichen neu erkennen
          </Button>
        </div>
        <Select
          label="Dezimalzeichen"
          name="decimalSeparator"
          defaultValue={reading.decimalSeparator}
          options={[
            { id: ",", name: "Komma" },
            { id: ".", name: "Punkt" },
          ]}
        />
        <Select
          label="Datum mit Schrägstrich"
          name="slashDates"
          defaultValue={reading.slashDates}
          options={[
            { id: "dd/mm/yyyy", name: "Tag, Monat, Jahr" },
            { id: "mm/dd/yyyy", name: "Monat, Tag, Jahr" },
          ]}
        />
        <Field
          label="Trennzeichen bei Mehrfachauswahl"
          name="listSeparator"
          defaultValue={reading.listSeparator}
          maxLength={5}
        />
        <Select
          label="Zieltabelle"
          name="target"
          defaultValue={target}
          options={[
            { id: "", name: "Automatisch (neu oder schon bekannt)" },
            { id: "neu", name: "Neue Tabelle" },
            ...tables,
          ]}
        />
        <Field
          label="Name einer neuen Tabelle"
          name="tableName"
          defaultValue={reading.tableName}
          required
          maxLength={100}
        />
      </div>
      {!hasId && (
        <Notice>
          Ohne Spalte für die Herkunfts-ID legt ein zweiter Import alle Einträge
          erneut an.
        </Notice>
      )}
      <ul className="flex flex-col gap-3">
        {columns.map((column, n) => (
          <li
            key={column.column}
            className="border-control rounded-box flex min-w-0 flex-col gap-2 border p-3"
          >
            <input type="hidden" name={`column.${n}`} value={column.column} />
            <input type="hidden" name={`format.${n}`} value={column.format} />
            <p className="text-sm font-semibold wrap-anywhere">
              {column.header || `Spalte ${column.column}`}
            </p>
            {column.examples.length > 0 && (
              <p className="text-muted text-sm wrap-anywhere">
                Beispiele: {column.examples.join(" | ")}
              </p>
            )}
            <div className="grid gap-2 sm:grid-cols-3">
              <Select
                label={`Verwendung von ${column.header}`}
                name={`use.${n}`}
                defaultValue={column.use}
                options={[
                  { id: "field", name: "Feld" },
                  { id: "originId", name: "Herkunfts-ID" },
                  { id: "description", name: "Beschreibung" },
                  { id: "skip", name: "Auslassen" },
                ]}
              />
              <Select
                label={`Typ von ${column.header}`}
                name={`type.${n}`}
                defaultValue={column.type}
                options={types}
              />
              <Field
                label={`Feldname von ${column.header}`}
                name={`name.${n}`}
                defaultValue={column.name}
                maxLength={100}
              />
            </div>
          </li>
        ))}
      </ul>
      <Answer state={state} path={job.path} />
      <Button
        type="submit"
        name="intent"
        value="read"
        look="primary"
        disabled={pending}
        className="self-start"
      >
        Spalten übernehmen
      </Button>
    </form>
  );
}

export type MappingRow = {
  key: string;
  label: string;
  choice: string;
  choices: { id: string; name: string }[];
  /** Of a person: who can be chosen as well. */
  people?: PeopleChoice;
  notices: string[];
  /** Null where a new one has no type to choose. */
  type: string | null;
  types: { id: string; name: string }[] | null;
};
export type FieldRow = MappingRow & { options: MappingRow[] };
export type TableRow = MappingRow & { fields: FieldRow[] };

const valuesOf = (rows: MappingRow[]) =>
  rows.flatMap((row): [string, string[]][] => [
    [`choice:${row.key}`, [row.choice]],
    ...(row.types
      ? [[`type:${row.key}`, [row.type ?? ""]] as [string, string[]]]
      : []),
  ]);
const allRows = (tables: TableRow[], persons: MappingRow[]) => [
  ...tables.flatMap((table) => [
    table,
    ...table.fields.flatMap((field) => [field, ...field.options]),
  ]),
  ...persons,
];

function Entry({ row }: { row: MappingRow }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input type="hidden" name={`initial:${row.key}`} value={row.choice} />
      <input type="hidden" name={`label:${row.key}`} value={row.label} />
      <Select
        label={row.label}
        name={`choice:${row.key}`}
        defaultValue={row.choice}
        options={row.choices}
        people={row.people}
      />
      {row.types && (
        <>
          <input
            type="hidden"
            name={`initialType:${row.key}`}
            value={row.type ?? ""}
          />
          <Select
            label={`Typ von ${row.label}, falls neu`}
            name={`type:${row.key}`}
            defaultValue={row.type ?? ""}
            options={
              row.type === null
                ? [{ id: "", name: "Wie vorgeschlagen" }, ...row.types]
                : row.types
            }
          />
        </>
      )}
      {row.notices.map((notice) => (
        <p key={notice} className="text-muted text-sm">
          {notice}
        </p>
      ))}
    </div>
  );
}

export function MappingForm({
  tables,
  persons,
  ...job
}: JobRef & { tables: TableRow[]; persons: MappingRow[] }) {
  const { action, pending, onSubmit, state } = useSent(mappingAction);
  const [saved, setSaved] = useState<BaseImportAnswer>(null);
  if (state?.tone === "info" && state !== saved) setSaved(state);
  const { shown, form } = useDraft(
    { version: job.version, tables, persons },
    {
      answer: saved,
      fields: (next) =>
        Object.fromEntries(valuesOf(allRows(next.tables, next.persons))),
    },
  );
  const send = (intent: string, label: string, primary = false) => (
    <Button
      type="submit"
      name="intent"
      value={intent}
      look={primary ? "primary" : "secondary"}
      disabled={pending}
      className="text-sm"
    >
      {label}
    </Button>
  );
  return (
    <form
      {...form}
      action={action}
      onSubmit={onSubmit}
      aria-label="Zuordnung"
      className="flex flex-col gap-3"
    >
      <Hidden {...job} version={shown.version} />
      <div className="flex flex-wrap gap-2">
        {send("preview", "Vorschau anfordern", true)}
        {send("save", "Zuordnung speichern")}
      </div>
      <Answer state={state} path={job.path} />
      {shown.tables.map((table) => {
        const notes = table.fields.filter((f) => f.notices.length > 0).length;
        return (
          <details
            key={table.key}
            className="border-control rounded-box min-w-0 border px-3"
          >
            <summary className="min-h-target flex flex-wrap items-center gap-x-2 text-sm">
              <span className="font-semibold wrap-anywhere">{table.label}</span>
              <span className="text-muted">
                Felder: {table.fields.length}
                {notes > 0 && `, mit Hinweis: ${notes}`}
              </span>
            </summary>
            <div className="flex min-w-0 flex-col gap-3 pb-3">
              <Entry row={table} />
              {table.fields.map((field) => (
                <div key={field.key} className="flex min-w-0 flex-col gap-2">
                  <Entry row={field} />
                  {field.options.length > 0 && (
                    <details>
                      <summary className="min-h-target flex items-center text-sm underline">
                        Optionen von {field.label}: {field.options.length}
                      </summary>
                      <div className="flex flex-col gap-2 pl-3">
                        {field.options.map((option) => (
                          <Entry key={option.key} row={option} />
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </details>
        );
      })}
      {shown.persons.length > 0 && (
        <details className="border-control rounded-box border px-3">
          <summary className="min-h-target flex items-center text-sm font-semibold">
            Personen: {shown.persons.length}
          </summary>
          <div className="flex flex-col gap-3 pb-3">
            {shown.persons.map((person) => (
              <Entry key={person.key} row={person} />
            ))}
          </div>
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        {send("preview", "Vorschau anfordern", true)}
      </div>
    </form>
  );
}

export type PreviewRow = {
  /** The table and id in the source. */
  key: string;
  title: string;
  /** Differs from what is there, so that it can be overwritten. */
  different: boolean;
  children: ReactNode;
};

/** The preview with the choice of what to overwrite, kept while paging and filtering. */
export function ExecuteForm({
  rows,
  canManage,
  needsManage,
  different,
  isClosed,
  announcement,
  children,
  ...job
}: JobRef & {
  rows: PreviewRow[];
  canManage: boolean;
  /** The import adds structure. */
  needsManage: boolean;
  /** Entries that differ, in the whole preview. */
  different: number;
  isClosed: boolean;
  /** What starting does. */
  announcement: string;
  /** Below the list, for paging. */
  children?: ReactNode;
}) {
  const { action, pending, onSubmit, state } = useSent(executeAction);
  const { keys, all, dropped, toggle, setAll } = useOverwriteChoice<string>(
    job.version,
  );
  const onPage = new Set(rows.map((row) => row.key));
  const chosen = all ? different : keys.size;
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-3">
      <Hidden {...job} />
      {!all &&
        [...keys]
          .filter((key) => !onPage.has(key))
          .map((key) => (
            <input key={key} type="hidden" name="chosen" value={key} />
          ))}
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li
            key={row.key}
            className="border-control rounded-box flex min-w-0 flex-col gap-2 border p-3 text-sm"
          >
            {row.children}
            {canManage && row.different && (
              <Check
                name="chosen"
                value={row.key}
                checked={all || keys.has(row.key)}
                disabled={all}
                onChange={(event) => toggle(row.key, event.target.checked)}
              >
                <span className="sr-only">{row.title}: </span>
                Überschreiben
              </Check>
            )}
          </li>
        ))}
      </ul>
      {children}
      {dropped && (
        <Notice>
          Die Vorschau wurde neu berechnet. Deine Auswahl ist aufgehoben.
        </Notice>
      )}
      {different > 0 &&
        (canManage ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-semibold">Überschreiben</legend>
            <p className="text-sm">
              Überschreiben ersetzt, was in Qatlas One steht, auch Änderungen
              von dort.
            </p>
            <Check
              name="all"
              checked={all}
              onChange={(event) => setAll(event.target.checked)}
            >
              Alle abweichenden Einträge überschreiben ({different})
            </Check>
            <p role="status" className="text-muted text-sm">
              {chosen === 0
                ? "Nichts gewählt. Abweichende Einträge bleiben unverändert."
                : `Zum Überschreiben gewählt: ${chosen} von ${different}.`}
            </p>
          </fieldset>
        ) : (
          <p className="text-sm">
            Ob abweichende Einträge überschrieben werden, entscheidet, wer diese
            Base verwaltet. Dein Import lässt sie unverändert.
          </p>
        ))}
      <Answer state={state} path={job.path} />
      {isClosed ? (
        <Notice tone="error">
          Diese Base ist archiviert oder gesperrt. Der Import lässt sich nicht
          starten.
        </Notice>
      ) : needsManage && !canManage ? (
        <Notice tone="error">
          Dieser Import legt neue Tabellen, Felder oder Optionen an. Starten
          kann ihn nur, wer diese Base verwaltet.
        </Notice>
      ) : (
        <>
          <p className="text-sm">{announcement}</p>
          <SubmitButton busy={pending}>Import starten</SubmitButton>
        </>
      )}
    </form>
  );
}
