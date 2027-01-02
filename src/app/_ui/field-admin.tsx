"use client";

import { useActionState, useId, type ComponentProps } from "react";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import type { FieldType } from "@/lib/fields/value";
import { TEAMSPACE_DESCRIPTION_MAX_LENGTH } from "@/lib/teamspaces/rules";
import { Button } from "./button";
import { useDraft } from "./draft";
import { Field, Notice, TextArea } from "./form";

/** Changing a field, for whatever server actions the page passes. */

export type FieldFormState = {
  tone: "info" | "error";
  message: string;
  /** Counts the answers, so that the inputs are filled anew after each. */
  attempt: number;
  /** What was entered and not accepted. */
  form?: {
    name?: string;
    description?: string;
    type?: FieldType;
  };
} | null;

export type FieldFormAction = (
  previous: FieldFormState,
  form: FormData,
) => Promise<FieldFormState>;

/** Names the page needs to find the object again, sent along as hidden inputs. */
type Hidden = Record<string, string>;

export function HiddenInputs({ values }: { values: Hidden }) {
  return Object.entries(values).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

/**
 * Submit button that stays focusable while it cannot act: a disabled one would drop the focus
 * during the request and at either end of the order.
 */
export function ActionButton({
  blocked,
  className = "",
  ...button
}: { blocked: boolean } & ComponentProps<typeof Button>) {
  return (
    <Button
      type="submit"
      aria-disabled={blocked}
      className={`aria-disabled:opacity-60 ${className}`}
      {...button}
      onClick={(event) => {
        if (blocked) event.preventDefault();
      }}
    />
  );
}

function DescriptionInput({ value }: { value?: string }) {
  const hint = useId();
  return (
    <div className="flex flex-col gap-1">
      <TextArea
        label="Beschreibung"
        name="description"
        rows={3}
        defaultValue={value}
        maxLength={TEAMSPACE_DESCRIPTION_MAX_LENGTH}
        aria-describedby={hint}
      />
      <p id={hint} className="text-muted text-sm">
        Sie erscheint am Spaltentitel der Tabellen und am Feld der Aufgabe.
      </p>
    </div>
  );
}

/** Rename, describe, archive and bring back one field. */
export function ChangeFieldForm({
  action: changeAction,
  hidden,
  field,
}: {
  action: FieldFormAction;
  hidden: Hidden;
  field: {
    id: string;
    name: string;
    description: string;
    archived: boolean;
    version: number;
  };
}) {
  const [state, action, pending] = useActionState(changeAction, null);
  const hint = useId();
  // `base…` is what the server holds, the others what the inputs show.
  const latest = {
    version: field.version,
    baseName: field.name,
    baseDescription: field.description,
    name: field.name,
    description: field.description,
  };
  const entered = state?.form;
  const { shown, form } = useDraft(latest, {
    answer: state,
    unsaved: entered && {
      ...latest,
      name: entered.name ?? field.name,
      description: entered.description ?? field.description,
    },
    fields: (next) => ({
      name: [next.name],
      description: [next.description],
    }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          ...hidden,
          fieldId: field.id,
          version: String(shown.version),
          baseName: shown.baseName,
          baseDescription: shown.baseDescription,
        }}
      />
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name}
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <DescriptionInput value={shown.description} />
      {!field.archived && (
        <p id={hint} className="text-muted text-sm">
          Beim Archivieren bleiben vorhandene Werte erhalten.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {/* First, so that Enter in the name field saves. */}
        <ActionButton
          name="intent"
          value="save"
          blocked={pending}
          aria-label={`Speichern: ${field.name}`}
          className="text-sm"
        >
          Speichern
        </ActionButton>
        <ActionButton
          name="intent"
          value={field.archived ? "restore" : "archive"}
          blocked={pending}
          aria-label={`${field.archived ? "Zurückholen" : "Archivieren"}: ${field.name}`}
          aria-describedby={field.archived ? undefined : hint}
          className="text-sm"
          formNoValidate
        >
          {field.archived ? "Zurückholen" : "Archivieren"}
        </ActionButton>
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
