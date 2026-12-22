"use client";

import { useActionState } from "react";
import { Check, Select } from "@/app/_ui/choice";
import {
  ActionButton,
  HiddenInputs,
  type FieldFormState,
} from "@/app/_ui/field-admin";
import { FieldInput, type FieldChoice } from "@/app/_ui/field-input";
import { Notice } from "@/app/_ui/form";
import type { FieldTarget, FieldType, FieldValue } from "@/lib/fields";
import {
  addFieldAction,
  changeBindingAction,
  orderFieldAction,
  saveValueAction,
} from "./actions";

type Choices = {
  type: FieldType;
  options: FieldChoice[];
  people: { id: string; name: string }[];
};

/** The input of a value or default value; what was not accepted stays in it. */
function ValueInput({
  label,
  value,
  entered,
  attempt = 0,
  type,
  options,
  people,
}: Choices & {
  label: string;
  value: FieldValue;
  entered?: string[];
  attempt?: number;
}) {
  return (
    <FieldInput
      // React does not move the defaults of mounted inputs, so new ones take their place.
      key={`${attempt}-${JSON.stringify(value)}`}
      type={type}
      name="value"
      label={label}
      value={
        entered === undefined
          ? value
          : type === "multi_select"
            ? entered
            : (entered[0] ?? null)
      }
      options={options}
      people={people}
    />
  );
}

export function ValueForm({
  projectId,
  version,
  fieldId,
  name,
  value,
  ...choices
}: Choices & {
  projectId: string;
  version: number;
  fieldId: string;
  name: string;
  value: FieldValue;
}) {
  const [state, action, pending] = useActionState(saveValueAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          projectId,
          fieldId,
          type: choices.type,
          version: String(version),
        }}
      />
      <ValueInput
        label={`Wert: ${name}`}
        value={value}
        entered={state?.entered?.value}
        attempt={state?.attempt}
        {...choices}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <ActionButton
        blocked={pending}
        aria-label={`Wert speichern: ${name}`}
        className="self-start text-sm"
      >
        Wert speichern
      </ActionButton>
    </form>
  );
}

export function BindingForm({
  projectId,
  bindingId,
  version,
  name,
  required,
  defaultValue,
  ...choices
}: Choices & {
  projectId: string;
  bindingId: string;
  version: number;
  name: string;
  required: boolean;
  defaultValue: FieldValue;
}) {
  const [state, action, pending] = useActionState(changeBindingAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          projectId,
          bindingId,
          type: choices.type,
          version: String(version),
          base: JSON.stringify(defaultValue),
        }}
      />
      <Check
        key={`${state?.attempt ?? 0}-${required}`}
        name="required"
        defaultChecked={state?.entered?.required ?? required}
      >
        Pflichtfeld
      </Check>
      <ValueInput
        label="Standardwert"
        value={defaultValue}
        entered={state?.entered?.value}
        attempt={state?.attempt}
        {...choices}
      />
      <p className="text-muted text-sm">
        Standardwerte wirken nur bei neuen Aufgaben.
      </p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <ActionButton
        blocked={pending}
        aria-label={`Pflicht und Standardwert speichern: ${name}`}
        className="self-start text-sm"
      >
        Speichern
      </ActionButton>
    </form>
  );
}

export function OrderForm({
  projectId,
  bindingId,
  version,
  name,
  upAfter,
  downAfter,
}: {
  projectId: string;
  bindingId: string;
  version: number;
  name: string;
  /** Where the buttons move the field: behind this one, null is the front, undefined nowhere. */
  upAfter: string | null | undefined;
  downAfter: string | undefined;
}) {
  const [state, action, pending] = useActionState<FieldFormState, FormData>(
    orderFieldAction,
    null,
  );
  const button = (
    intent: string,
    text: string,
    label: string,
    blocked: boolean,
  ) => (
    <ActionButton
      name="intent"
      value={intent}
      blocked={pending || blocked}
      aria-label={`${label}: ${name}`}
      className="text-sm"
    >
      {text}
    </ActionButton>
  );
  return (
    <form action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          projectId,
          bindingId,
          version: String(version),
          upAfter: upAfter ?? "",
          downAfter: downAfter ?? "",
        }}
      />
      <div className="flex gap-2">
        {button("up", "↑", "Nach oben", upAfter === undefined)}
        {button("down", "↓", "Nach unten", downAfter === undefined)}
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

export function AddFieldForm({
  projectId,
  target,
  fields,
}: {
  projectId: string;
  target: FieldTarget;
  fields: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState<FieldFormState, FormData>(
    addFieldAction,
    null,
  );
  const none = fields.length === 0;
  return (
    <form action={action} className="flex flex-col gap-2">
      <HiddenInputs values={{ projectId, target }} />
      {none ? (
        <p className="text-muted text-sm">Kein weiteres Feld zur Wahl.</p>
      ) : (
        <>
          <Select
            key={state?.attempt ?? 0}
            label="Feld aus dem Katalog"
            name="fieldId"
            options={fields}
          />
          <p className="text-muted text-sm">
            Ein hinzugefügtes Feld lässt sich nicht wieder entfernen.
          </p>
        </>
      )}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <ActionButton blocked={pending || none} className="self-start text-sm">
        Feld hinzufügen
      </ActionButton>
    </form>
  );
}
