"use client";

import { startTransition, useActionState, useState } from "react";
import { Button } from "@/app/_ui/button";
import { controlClass, Select } from "@/app/_ui/choice";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { CSV_ATTRIBUTES, CSV_DATE_FORMATS } from "@/lib/import/columns";
import { IMPORT_MAX_BYTES } from "@/lib/import/format";
import { PRIORITIES, type Priority } from "@/lib/tasks/rules";
import { uploadAction, type Analysis } from "./actions";
import { ATTRIBUTE_LABELS, DATE_LABELS } from "./messages";
import { useFieldError } from "@/app/_ui/field-error";

const DELIMITERS = [
  { id: ",", name: "Komma" },
  { id: ";", name: "Semikolon" },
  { id: "\t", name: "Tabulator" },
];
const VALUE_TYPES = [
  { id: "text", name: "Text oder Auswahl oder Person" },
  { id: "number", name: "Zahl" },
  { id: "boolean", name: "Ja oder Nein" },
  { id: "date", name: "Datum" },
  { id: "list", name: "Mehrere Werte" },
];
const PRIORITY_LABELS: Record<Priority, string> = {
  none: "Keine",
  low: "Niedrig",
  medium: "Mittel",
  high: "Hoch",
  urgent: "Dringend",
};
const TOO_LARGE = `Die Datei ist größer als ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Teile sie in mehrere Importe.`;

export function UploadForm({
  workspaceId,
  projectId,
  timeZones,
}: {
  workspaceId: string;
  projectId: string;
  timeZones: string[];
}) {
  const [state, action, pending] = useActionState(uploadAction, null);
  // A changed file or delimiter makes the analysis on screen wrong.
  const [stale, setStale] = useState(false);
  const [tooLarge, setTooLarge] = useState(false);
  const needed = useFieldError();
  const analysis = stale ? undefined : state?.analysis;

  return (
    <form
      action={action}
      className="flex flex-col gap-4"
      // Sent by hand: React empties a form after its action, the file included.
      onSubmit={(event) => {
        event.preventDefault();
        const { submitter } = event.nativeEvent as SubmitEvent;
        const data = new FormData(event.currentTarget, submitter);
        const file = data.get("file");
        const large = file instanceof File && file.size > IMPORT_MAX_BYTES;
        setTooLarge(large);
        if (large) return;
        setStale(false);
        startTransition(() => action(data));
      }}
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <label className="flex min-w-0 flex-col gap-1">
          <span>Datei (CSV oder offenes Format als JSON)</span>
          <input
            type="file"
            name="file"
            accept=".csv,.json,.txt,text/csv,application/json"
            required
            className={controlClass}
            onChange={() => {
              setStale(true);
              setTooLarge(false);
            }}
            {...needed.control}
          />
        </label>
        {needed.error}
      </div>
      <Select
        label="Trennzeichen bei CSV"
        name="delimiter"
        empty="Automatisch erkennen"
        options={DELIMITERS}
        onChange={() => setStale(true)}
      />
      <SubmitButton busy={pending}>Datei prüfen</SubmitButton>
      {tooLarge && <Notice tone="error">{TOO_LARGE}</Notice>}
      {state?.message && <Notice tone="error">{state.message}</Notice>}
      {analysis && (
        <ColumnMapping
          analysis={analysis}
          pending={pending}
          timeZones={timeZones}
        />
      )}
    </form>
  );
}

function ColumnMapping({
  analysis,
  pending,
  timeZones,
}: {
  analysis: Analysis;
  pending: boolean;
  timeZones: string[];
}) {
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-base font-semibold">Spalten zuordnen</h3>
      <p className="text-muted text-sm">
        {analysis.rows} Datenzeilen. Vorgeschlagene Ziele sind schon gewählt.
      </p>
      {analysis.columns.map(({ column, name, examples, suggestion }) => {
        const title = name || `Spalte ${column}`;
        return (
          <fieldset
            key={`${column} ${name}`}
            className="border-control rounded-box flex min-w-0 flex-col gap-2 border p-3"
          >
            <legend className="px-1 text-sm font-medium break-all">
              {title}
            </legend>
            {examples.length > 0 && (
              <p className="text-muted text-sm break-all">
                Beispiele: {examples.join(" | ")}
              </p>
            )}
            <Select
              label={`Ziel für ${title}`}
              name={`to.${column}`}
              empty="Nicht übernehmen"
              defaultValue={suggestion ?? ""}
              options={[
                ...CSV_ATTRIBUTES.map((id) => ({
                  id,
                  name: ATTRIBUTE_LABELS[id],
                })),
                { id: "customField", name: "Eigenes Feld" },
              ]}
            />
            <details>
              <summary className="min-h-target flex items-center text-sm">
                Angaben für ein eigenes Feld
              </summary>
              <div className="flex flex-col gap-2">
                <Field
                  label={`Feldname für ${title}`}
                  name={`name.${column}`}
                  defaultValue={name}
                  maxLength={200}
                />
                <Select
                  label={`Art der Werte in ${title}`}
                  name={`type.${column}`}
                  options={VALUE_TYPES}
                />
              </div>
            </details>
          </fieldset>
        );
      })}
      <Field
        label="Quelle (bei jedem Import von dort gleich, zum Beispiel tracker:team)"
        name="source"
        maxLength={200}
      />
      <Select
        label="Datumsformat"
        name="dateFormat"
        options={CSV_DATE_FORMATS.map((id) => ({
          id,
          name: DATE_LABELS[id]!,
        }))}
      />
      <Field
        label="Zeitzone (nur für Werte mit Uhrzeit)"
        name="timeZone"
        list="import-time-zones"
        placeholder="Europe/Berlin"
      />
      <datalist id="import-time-zones">
        {timeZones.map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <Field
        label="Trennzeichen zwischen mehreren Werten"
        name="listSeparator"
        defaultValue=","
        maxLength={5}
      />
      <Select
        label="Dezimalzeichen"
        name="decimalSeparator"
        defaultValue={analysis.delimiter === ";" ? "," : "."}
        options={[
          { id: ",", name: "Komma" },
          { id: ".", name: "Punkt" },
        ]}
      />
      <details>
        <summary className="min-h-target flex items-center text-sm">
          Eigene Werte für Priorität und Ja oder Nein
        </summary>
        <div className="flex flex-col gap-2">
          <p className="text-muted text-sm">
            Werte der Datei, die so gelten sollen, mit Komma getrennt.
          </p>
          {PRIORITIES.map((priority) => (
            <Field
              key={priority}
              label={`Priorität ${PRIORITY_LABELS[priority]}`}
              name={`priority.${priority}`}
            />
          ))}
          <Field label="Ja" name="boolean.true" />
          <Field label="Nein" name="boolean.false" />
        </div>
      </details>
      <Button
        type="submit"
        name="intent"
        value="create"
        look="primary"
        disabled={pending}
      >
        Import anlegen
      </Button>
    </section>
  );
}
