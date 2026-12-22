"use client";

import { useActionState, useId } from "react";
import {
  ActionButton,
  HiddenInputs,
  type FieldFormState,
} from "@/app/_ui/field-admin";
import { Field, Notice } from "@/app/_ui/form";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import { changeFieldAction } from "./actions";

/** Rename, archive and bring back one field. */
export function ChangeFieldForm({
  workspaceId,
  field,
}: {
  workspaceId: string;
  field: { id: string; name: string; archived: boolean; version: number };
}) {
  const [state, action, pending] = useActionState<FieldFormState, FormData>(
    changeFieldAction,
    null,
  );
  const hint = useId();
  return (
    <form action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          workspaceId,
          fieldId: field.id,
          version: String(field.version),
          baseName: field.name,
        }}
      />
      <Field
        label="Name"
        name="name"
        defaultValue={state?.form?.name ?? field.name}
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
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
