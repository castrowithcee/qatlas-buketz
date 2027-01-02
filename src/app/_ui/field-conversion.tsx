"use client";

import { typeSign } from "@/app/_ui/field-table";
import { useActionState } from "react";
import { CONVERSIONS } from "@/lib/fields/conversion-rules";
import type { ConversionPreview, LostValue, NameCursor } from "@/lib/fields";
import type { FieldType } from "@/lib/fields/value";
import { Check, Select } from "./choice";
import { ActionButton, HiddenInputs } from "./field-admin";
import { FIELD_TYPE_LABELS } from "./field-type-labels";
import { Notice } from "./form";

/** Changing the type of a field: choose the target, look at the preview, confirm. */

export type ShownPreview = {
  preview: ConversionPreview;
  items: Pick<LostValue, "target" | "id" | "name" | "text">[];
  next: NameCursor | null;
  /** Not the first page of the values. */
  later: boolean;
};

export type ConversionState = {
  /** Counts the answers, so that the inputs are filled anew after each. */
  attempt: number;
  tone: "info" | "error";
  message: string;
  target: FieldType;
  shown?: ShownPreview;
  /** The confirmation stays ticked when something else was refused. */
  confirmed?: boolean;
} | null;

export type ConversionAction = (
  previous: ConversionState,
  form: FormData,
) => Promise<ConversionState>;

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export function ConvertFieldForm({
  action: convertAction,
  workspaceId,
  field,
}: {
  action: ConversionAction;
  workspaceId: string;
  field: { id: string; name: string; type: FieldType };
}) {
  const [state, action, pending] = useActionState(convertAction, null);
  const targets = CONVERSIONS[field.type];
  if (targets.length === 0) {
    return (
      <p className="text-muted text-sm">
        Ein Personenfeld lässt sich nicht umwandeln. Brauchst du einen anderen
        Typ, lege ein neues Feld an und archiviere dieses.
      </p>
    );
  }
  const hidden = { workspaceId, fieldId: field.id };
  return (
    // Open after an answer, also when the page was loaded anew without JavaScript.
    <details open={state ? true : undefined}>
      <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
        Typ umwandeln<span className="sr-only">: {field.name}</span>
      </summary>
      <div className="flex min-w-0 flex-col gap-3">
        <form action={action} className="flex flex-col gap-2">
          <HiddenInputs values={hidden} />
          <Select
            key={state?.attempt ?? 0}
            label="Neuer Typ"
            // Not "type": that names the type of the form that creates a field.
            name="to"
            defaultValue={state?.target}
            options={targets.map((id) => ({
              id,
              name: FIELD_TYPE_LABELS[id],
              sign: typeSign(id),
            }))}
          />
          <ActionButton
            name="intent"
            value="preview"
            blocked={pending}
            aria-label={`Vorschau ansehen: ${field.name}`}
            className="self-start text-sm"
          >
            Vorschau ansehen
          </ActionButton>
        </form>
        {state && <Notice tone={state.tone}>{state.message}</Notice>}
        {state?.shown && (
          <form
            action={action}
            className="flex min-w-0 flex-col gap-3"
            aria-label={`Vorschau: ${field.name}`}
          >
            <HiddenInputs
              values={{
                ...hidden,
                to: state.shown.preview.type,
                state: state.shown.preview.state,
                afterName: state.shown.next?.name ?? "",
                afterId: state.shown.next?.id ?? "",
              }}
            />
            <Preview shown={state.shown} pending={pending} />
            {state.shown.preview.values.notConvertible > 0 && (
              <Check
                key={state.attempt}
                name="emptied"
                value={state.shown.preview.values.notConvertible}
                defaultChecked={state.confirmed}
              >
                Ja,{" "}
                {count(
                  state.shown.preview.values.notConvertible,
                  "Wert leeren, der sich nicht umwandeln lässt",
                  "Werte leeren, die sich nicht umwandeln lassen",
                )}
              </Check>
            )}
            <ActionButton
              name="intent"
              value="convert"
              look="primary"
              blocked={pending}
              aria-label={`Umwandeln: ${field.name}`}
              className="self-start text-sm"
            >
              In {FIELD_TYPE_LABELS[state.shown.preview.type]} umwandeln
            </ActionButton>
          </form>
        )}
      </div>
    </details>
  );
}

const TARGETS = { task: "Aufgabe", project: "Projekt", page: "Seite" };

function Preview({
  shown: { preview, items, next, later },
  pending,
}: {
  shown: ShownPreview;
  pending: boolean;
}) {
  const { values, defaults } = preview;
  const paging = (intent: string, text: string) => (
    <ActionButton
      name="intent"
      value={intent}
      blocked={pending}
      className="self-start text-sm"
    >
      {text}
    </ActionButton>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere">
      <h3 className="font-semibold">
        Vorschau: Umwandlung in {FIELD_TYPE_LABELS[preview.type]}
      </h3>
      <ul className="flex flex-col gap-1">
        <li>Werte: {values.total}</li>
        <li>Übernommen: {values.converted}</li>
        <li>Nicht umwandelbar: {values.notConvertible}</li>
        {values.hidden > 0 && (
          <li>
            Von allen für dich verborgen oder im Papierkorb: {values.hidden},
            davon nicht umwandelbar: {values.hiddenNotConvertible}
          </li>
        )}
      </ul>
      {(items.length > 0 || later) && (
        <div className="flex flex-col gap-2">
          <h4 className="font-semibold">Werte, die geleert werden</h4>
          <ul
            aria-label="Werte, die geleert werden"
            className="divide-line border-line rounded-box divide-y border"
          >
            {items.map((item) => (
              <li key={`${item.target} ${item.id}`} className="p-2">
                <p className="font-medium">
                  {TARGETS[item.target]}: {item.name}
                </p>
                <p className="whitespace-pre-wrap">Alter Wert: {item.text}</p>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            {later && paging("first", "Zum Anfang")}
            {next && paging("next", "Weitere Werte")}
          </div>
        </div>
      )}
      <Options title="Neue Optionen" options={preview.newOptions} isNew />
      <Options
        title="Wieder aktivierte Optionen"
        options={preview.reactivatedOptions}
      />
      {preview.deactivatedOptions > 0 && (
        <p>Deaktivierte Optionen: {preview.deactivatedOptions}</p>
      )}
      {defaults.total > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="font-semibold">Standardwerte</h4>
          <p>
            Betroffen: {defaults.total}, davon werden entfernt:{" "}
            {defaults.notConvertible}
          </p>
          <ul aria-label="Standardwerte" className="flex flex-col gap-2">
            {defaults.items.map((item) => (
              <li key={item.projectFieldId}>
                <p className="font-medium">
                  {item.projectName},{" "}
                  {item.target === "task" ? "Aufgaben" : "Projekt"}
                </p>
                <p className="whitespace-pre-wrap">Alt: {item.text}</p>
                <p className="whitespace-pre-wrap">
                  Neu: {item.newText ?? "wird entfernt"}
                </p>
              </li>
            ))}
          </ul>
          {defaults.hidden > 0 && (
            <p>
              In Projekten, die du nicht siehst: {defaults.hidden}, davon werden
              entfernt: {defaults.hiddenNotConvertible}
            </p>
          )}
        </div>
      )}
      {preview.withoutHistory && (
        <p className="font-medium">
          Werte an Projekten haben keinen Verlauf. Ihren alten Wert nennt nur
          diese Vorschau.
        </p>
      )}
    </div>
  );
}

function Options({
  title,
  options,
  isNew = false,
}: {
  title: string;
  options: ConversionPreview["newOptions"];
  isNew?: boolean;
}) {
  if (options.total === 0) return null;
  // Unnamed new options are told apart below, unnamed old ones are just more.
  const more = options.total - options.names.length;
  const others = isNew ? more - options.unnamed : more;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="font-semibold">
        {title}: {options.total}
      </h4>
      {options.names.length > 0 && (
        <ul aria-label={title} className="list-disc pl-5">
          {options.names.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
      {others > 0 && <p>Weitere: {others}</p>}
      {isNew && options.unnamed > 0 && (
        <p className="font-medium">
          {count(options.unnamed, "Option wird", "Optionen werden")} nach Werten
          aus dem Papierkorb benannt. Danach sind diese Namen für alle sichtbar,
          die das Feld sehen.
        </p>
      )}
    </div>
  );
}
