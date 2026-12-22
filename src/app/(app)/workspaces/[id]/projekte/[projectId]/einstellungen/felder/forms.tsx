"use client";

import { useActionState } from "react";
import { Check, Select } from "@/app/_ui/choice";
import {
  ActionButton,
  HiddenInputs,
  type FieldFormState,
} from "@/app/_ui/field-admin";
import { useDraft } from "@/app/_ui/draft";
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

/** The input of a value or default value, filled anew after every answer. */
function ValueInput({
  label,
  value,
  attempt = 0,
  type,
  options,
  people,
}: Choices & { label: string; value: FieldValue; attempt?: number }) {
  return (
    <FieldInput
      key={attempt}
      type={type}
      name="value"
      label={label}
      value={value}
      options={options}
      people={people}
    />
  );
}

/** A value as the texts of its input. */
const texts = (value: FieldValue) =>
  value === null ? [] : [value].flat().map(String);

/** What the texts of a refused input show again. */
const enteredValue = (type: FieldType, entered: string[]): FieldValue =>
  type === "multi_select" ? entered : entered[0] || null;

export function ValueForm({
  projectId,
  version,
  fieldId,
  name,
  value,
  type,
  options,
  people,
}: Choices & {
  projectId: string;
  version: number;
  fieldId: string;
  name: string;
  value: FieldValue;
}) {
  const [state, action, pending] = useActionState(saveValueAction, null);
  // The options stay with the draft: a chosen one must not vanish from under the choice.
  const latest = { version, value, options, people };
  const entered = state?.entered?.value;
  const { shown, form } = useDraft(latest, {
    answer: state,
    unsaved: entered && { ...latest, value: enteredValue(type, entered) },
    fields: (next) => ({ value: texts(next.value) }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          projectId,
          fieldId,
          type,
          version: String(shown.version),
        }}
      />
      <ValueInput
        label={`Wert: ${name}`}
        value={shown.value}
        attempt={state?.attempt}
        type={type}
        options={shown.options}
        people={shown.people}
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
  type,
  options,
  people,
}: Choices & {
  projectId: string;
  bindingId: string;
  version: number;
  name: string;
  required: boolean;
  defaultValue: FieldValue;
}) {
  const [state, action, pending] = useActionState(changeBindingAction, null);
  // `base` is what the server holds, `value` what the input shows.
  const latest = {
    version,
    base: defaultValue,
    value: defaultValue,
    baseRequired: required,
    required,
    options,
    people,
  };
  const entered = state?.entered;
  const { shown, form } = useDraft(latest, {
    answer: state,
    // Only what was changed: the rest follows the current state.
    unsaved:
      entered?.value || entered?.required !== undefined
        ? {
            ...latest,
            value: entered.value
              ? enteredValue(type, entered.value)
              : defaultValue,
            required: entered.required ?? required,
          }
        : null,
    fields: (next) => ({
      required: next.required ? ["on"] : [],
      value: texts(next.value),
    }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          projectId,
          bindingId,
          type,
          version: String(shown.version),
          base: JSON.stringify(shown.base),
          baseRequired: String(shown.baseRequired),
        }}
      />
      <Check
        key={state?.attempt ?? 0}
        name="required"
        defaultChecked={shown.required}
      >
        Pflichtfeld
      </Check>
      <ValueInput
        label="Standardwert"
        value={shown.value}
        attempt={state?.attempt}
        type={type}
        options={shown.options}
        people={shown.people}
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
  // An untouched choice follows the list, a made one keeps it: else it would silently jump.
  const { shown, form } = useDraft(fields, {
    answer: state,
    fields: () => ({}),
  });
  const none = shown.length === 0;
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <HiddenInputs values={{ projectId, target }} />
      {none ? (
        <p className="text-muted text-sm">Kein weiteres Feld zur Wahl.</p>
      ) : (
        <>
          <Select
            key={state?.attempt ?? 0}
            label="Feld aus dem Katalog"
            name="fieldId"
            options={shown}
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
