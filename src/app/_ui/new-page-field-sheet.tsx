"use client";

import { useState } from "react";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import type { PageField } from "@/lib/fields";
import { FIELD_TYPES, hasOptions, type FieldType } from "@/lib/fields/value";
import type { PagePlace } from "@/lib/pages";
import { FieldTypeNote, TYPE_OPTIONS } from "./field-table";
import { Field } from "./form";
import { carriedValues, NewFieldValues } from "./field-values";
import { FormSheet } from "./form-sheet";
import { createPageFieldAction } from "./page-field-actions";
import { Select } from "./select";

/** For what a field counts. */
export type FieldScope = "project" | "workspace";

const SCOPES: Record<FieldScope, { name: string; note: string }> = {
  project: {
    name: "Nur dieses Projekt",
    note: "Das Feld gilt nur für dieses Projekt.",
  },
  workspace: {
    name: "Ganzer Workspace",
    note: "Das Feld gilt für den ganzen Workspace.",
  },
};

/** Defines a custom field from a page. */
export function NewPageFieldSheet({
  name,
  scopes,
  place,
  pageId,
  onCreated,
  onClose,
}: {
  /** To begin with. */
  name: string;
  /** Those to choose from, at least one. */
  scopes: FieldScope[];
  place: PagePlace;
  pageId: string;
  onCreated: (field: PageField) => void;
  onClose: () => void;
}) {
  const [type, setType] = useState<FieldType>(FIELD_TYPES[0]);
  const [error, setError] = useState<string>();
  return (
    <FormSheet
      title="Neues Feld"
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        const answer = await createPageFieldAction({
          place: { kind: place.kind, id: place.id },
          pageId,
          name: String(form.get("name")),
          type,
          options: carriedValues(form),
          scope: (form.get("scope") as FieldScope | null) ?? scopes[0]!,
        }).catch(() => ({
          status: "refused" as const,
          message:
            "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
        }));
        if (answer.status === "refused") return setError(answer.message);
        onCreated(answer.field);
      }}
    >
      <Field
        label="Name"
        name="name"
        defaultValue={name}
        autoComplete="off"
        data-autofocus
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <Select
        label="Typ"
        options={TYPE_OPTIONS}
        value={type}
        onChange={({ target }) => setType(target.value as FieldType)}
      />
      {hasOptions(type) && <NewFieldValues />}
      {scopes.length > 1 ? (
        <Select
          label="Gilt für"
          name="scope"
          options={scopes.map((id) => ({ id, name: SCOPES[id].name }))}
        />
      ) : (
        <p>{SCOPES[scopes[0]!].note}</p>
      )}
      <FieldTypeNote />
    </FormSheet>
  );
}
