"use client";

import { useState } from "react";
import { Button } from "../_ui/button";
import { Check } from "../_ui/choice";
import {
  FIELD_TYPES,
  FieldInput,
  formatFieldValue,
  isEmptyValue,
  type FieldType,
} from "../_ui/custom-field";
import { SaveMark } from "../_ui/save-state";
import { Sheet } from "../_ui/sheet";
import { PEOPLE, PROJECT, WORKSPACE, type ProjectField } from "./data";
import { SaveNotice } from "./save-notice";
import { usePrototype } from "./store";

const INPUT =
  "border-control bg-surface w-full rounded-md border px-3 text-base";

export function FieldEditor() {
  const { fields, catalog, tasks, saves, editFields, bindField } =
    usePrototype();
  const [editing, setEditing] = useState<ProjectField>();
  const usedIn = (field: ProjectField) =>
    tasks.filter((t) => !isEmptyValue(t.fields[field.id])).length;

  function move(at: number, by: number) {
    const next = [...fields];
    next.splice(at + by, 0, ...next.splice(at, 1));
    editFields(next, "order");
  }

  return (
    <div className="@container flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Felder</h1>
        <Button
          look="primary"
          icon="plus"
          onClick={() =>
            setEditing({ id: "", name: "", type: "text", required: false })
          }
        >
          Feld
        </Button>
      </div>
      <p className="text-muted text-sm">
        Diese Felder stehen in jeder Aufgabe von {PROJECT}, in dieser
        Reihenfolge.
      </p>
      <SaveNotice part="field:order" />
      <div className="grid grid-cols-1 items-start gap-6 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ul className="border-line bg-surface divide-line divide-y rounded-lg border">
          {fields.map((field, at) => (
            <li key={field.id} className="flex flex-wrap items-center pr-1">
              <button
                type="button"
                onClick={() => setEditing(field)}
                className="hover:bg-active flex min-w-0 flex-1 flex-col justify-center rounded-lg px-4 py-2 text-left"
              >
                <span className="flex flex-wrap items-center gap-x-2 text-base font-medium">
                  {field.name}
                  {field.required && (
                    <span className="bg-active rounded px-1.5 text-xs leading-5 font-normal">
                      Pflicht
                    </span>
                  )}
                  <SaveMark compact state={saves[`field:${field.id}`]?.state} />
                </span>
                <span className="text-muted text-[0.8125rem]">
                  {FIELD_TYPES[field.type]}
                  {field.unit && ` in ${field.unit}`}
                  {field.options &&
                    `: ${field.options
                      .filter((o) => !o.inactive)
                      .map((o) => o.name)
                      .join(", ")}`}
                  {!isEmptyValue(field.defaultValue) &&
                    `, Standard: ${formatFieldValue(field, field.defaultValue)}`}
                </span>
              </button>
              <Button
                look="quiet"
                icon="arrowUp"
                label={`${field.name} nach oben`}
                disabled={at === 0}
                onClick={() => move(at, -1)}
              />
              <Button
                look="quiet"
                icon="arrowDown"
                label={`${field.name} nach unten`}
                disabled={at === fields.length - 1}
                onClick={() => move(at, 1)}
              />
              {saves[`field:${field.id}`]?.state === "failed" && (
                <div className="w-full p-2">
                  <SaveNotice part={`field:${field.id}`} />
                </div>
              )}
            </li>
          ))}
        </ul>

        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">
            Im Katalog von {WORKSPACE}
          </h2>
          <p className="text-muted text-sm">
            Andere Projekte nutzen diese Felder schon. Werte bleiben erhalten,
            wenn du ein Feld hinzufügst oder entfernst.
          </p>
          {catalog.length === 0 ? (
            <p className="border-control rounded-lg border border-dashed p-3 text-sm">
              Alle Felder des Katalogs sind in diesem Projekt.
            </p>
          ) : (
            <ul className="border-line bg-surface divide-line divide-y rounded-lg border">
              {catalog.map((field) => (
                <li
                  key={field.id}
                  className="flex flex-wrap items-center gap-x-3 py-1 pr-2 pl-4"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-base">{field.name}</span>
                    <span className="text-muted block text-[0.8125rem]">
                      {FIELD_TYPES[field.type]}
                    </span>
                  </span>
                  <Button
                    aria-label={`${field.name} hinzufügen`}
                    onClick={() => bindField(field, true)}
                  >
                    Hinzufügen
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {editing && (
        <FieldSheet
          field={editing}
          used={usedIn(editing)}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}

function FieldSheet({
  field,
  used,
  onClose,
}: {
  field: ProjectField;
  used: number;
  onClose: () => void;
}) {
  const { fields, editFields, bindField, tasks } = usePrototype();
  const [draft, setDraft] = useState(field);
  const [option, setOption] = useState("");
  const isNew = field.id === "";
  const change = (next: Partial<ProjectField>) =>
    setDraft((d) => ({ ...d, ...next }));
  const hasOptions = draft.type === "select" || draft.type === "multiselect";
  const options = draft.options ?? [];
  const optionUsed = (id: string) =>
    tasks.some((t) => [t.fields[field.id]].flat().includes(id));
  const missing = tasks.length - used;

  function save() {
    const done: ProjectField = {
      ...draft,
      id: isNew ? `feld-${crypto.randomUUID()}` : field.id,
      name: draft.name.trim(),
      options: hasOptions ? options : undefined,
    };
    editFields(
      isNew
        ? [...fields, done]
        : fields.map((f) => (f.id === field.id ? done : f)),
      done.id,
    );
    onClose();
  }

  return (
    <Sheet
      title={isNew ? "Neues Feld" : "Feld bearbeiten"}
      onClose={onClose}
      footer={
        <>
          {!isNew && (
            <Button
              look="quiet"
              className="mr-auto"
              onClick={() => {
                bindField(field, false);
                onClose();
              }}
            >
              Aus Projekt entfernen
            </Button>
          )}
          <Button
            look="primary"
            disabled={
              !draft.name.trim() ||
              (hasOptions && options.every((o) => o.inactive))
            }
            onClick={save}
          >
            Speichern
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input
          className={INPUT}
          value={draft.name}
          onChange={(event) => change({ name: event.target.value })}
        />
      </label>
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1 text-sm">
          Typ
          <select
            className={`${INPUT} disabled:opacity-70`}
            value={draft.type}
            disabled={used > 0}
            onChange={(event) =>
              change({
                type: event.target.value as FieldType,
                defaultValue: undefined,
              })
            }
          >
            {Object.entries(FIELD_TYPES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {used > 0 && (
          <p className="text-muted text-sm">
            {used} {used === 1 ? "Aufgabe hat" : "Aufgaben haben"} hier einen
            Wert, deshalb ist der Typ fest.
          </p>
        )}
      </div>
      {draft.type === "number" && (
        <label className="flex flex-col gap-1 text-sm">
          Einheit (freiwillig)
          <input
            className={INPUT}
            value={draft.unit ?? ""}
            onChange={(event) =>
              change({ unit: event.target.value || undefined })
            }
          />
        </label>
      )}
      {hasOptions && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm">Auswahl</legend>
          {options.map((o) => (
            <div key={o.id} className="flex flex-wrap items-center gap-2">
              <input
                aria-label={`Name der Option ${o.name}`}
                className={`${INPUT} flex-[1_1_10rem] ${o.inactive ? "text-muted line-through" : ""}`}
                value={o.name}
                onChange={(event) =>
                  change({
                    options: options.map((x) =>
                      x.id === o.id ? { ...x, name: event.target.value } : x,
                    ),
                  })
                }
              />
              <Button
                look="quiet"
                onClick={() =>
                  change({
                    options:
                      o.inactive || optionUsed(o.id)
                        ? options.map((x) =>
                            x.id === o.id ? { ...x, inactive: !x.inactive } : x,
                          )
                        : options.filter((x) => x.id !== o.id),
                  })
                }
              >
                {o.inactive
                  ? "Aktivieren"
                  : optionUsed(o.id)
                    ? "Abschalten"
                    : "Löschen"}
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Neue Option"
              placeholder="Neue Option"
              className={`${INPUT} placeholder:text-muted flex-[1_1_10rem]`}
              value={option}
              onChange={(event) => setOption(event.target.value)}
            />
            <Button
              disabled={!option.trim()}
              onClick={() => {
                change({
                  options: [
                    ...options,
                    { id: crypto.randomUUID(), name: option.trim() },
                  ],
                });
                setOption("");
              }}
            >
              Ergänzen
            </Button>
          </div>
        </fieldset>
      )}
      <div className="flex flex-col">
        <Check
          checked={draft.required}
          onChange={(required) => change({ required })}
        >
          Pflichtfeld
        </Check>
        {draft.required && !field.required && missing > 0 && (
          <p className="bg-notice-soft text-notice rounded-md p-3 text-sm">
            {missing} {missing === 1 ? "Aufgabe hat" : "Aufgaben haben"} noch
            keinen Wert. Sie lassen sich weiter ändern, aber erst erledigen,
            wenn das Feld ausgefüllt ist. Erledigte bleiben erledigt.
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor="default">Standardwert für neue Aufgaben</label>
        <FieldInput
          id="default"
          field={draft}
          value={draft.defaultValue}
          people={PEOPLE}
          onChange={(defaultValue) => change({ defaultValue })}
        />
      </div>
    </Sheet>
  );
}
