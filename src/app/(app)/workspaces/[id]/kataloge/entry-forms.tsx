"use client";

import { useActionState } from "react";
import type { CatalogEntry } from "@/lib/catalogs";
import {
  ENTRY_NAME_MAX_LENGTH,
  hasColor,
  STATUS_CATEGORIES,
  type Catalog,
} from "@/lib/catalogs/rules";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { ColorSelect } from "@/app/_ui/color";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { changeEntryAction, createEntryAction } from "./actions";
import { CATEGORY_LABELS } from "./labels";

export function CreateEntryForm({
  workspaceId,
  catalog,
}: {
  workspaceId: string;
  catalog: Catalog;
}) {
  const [state, action, pending] = useActionState(createEntryAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="catalog" value={catalog} />
      <Field
        label="Neuer Eintrag"
        name="name"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      {catalog === "statuses" && (
        <Select
          label="Kategorie (bleibt danach fest)"
          name="category"
          options={STATUS_CATEGORIES.map((id) => ({
            id,
            name: CATEGORY_LABELS[id],
          }))}
        />
      )}
      {hasColor(catalog) && <ColorSelect />}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Anlegen</SubmitButton>
    </form>
  );
}

export function ChangeEntryForm({
  workspaceId,
  catalog,
  entry,
  upAfter,
  downAfter,
}: {
  workspaceId: string;
  catalog: Catalog;
  entry: CatalogEntry;
  /** Where the buttons move the entry: behind this one, null is the front, undefined nowhere. */
  upAfter: string | null | undefined;
  downAfter: string | undefined;
}) {
  const [state, action, pending] = useActionState(changeEntryAction, null);
  const button = (intent: string, text: string, label = text) => (
    <Button
      type="submit"
      name="intent"
      value={intent}
      disabled={pending}
      aria-label={`${label}: ${entry.name}`}
      className="text-sm"
      formNoValidate
    >
      {text}
    </Button>
  );
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="catalog" value={catalog} />
      <input type="hidden" name="entryId" value={entry.id} />
      <input type="hidden" name="version" value={entry.version} />
      <input type="hidden" name="upAfter" value={upAfter ?? ""} />
      <input type="hidden" name="downAfter" value={downAfter ?? ""} />
      <Field
        label="Name"
        name="name"
        defaultValue={entry.name}
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      {hasColor(catalog) && <ColorSelect value={entry.color} />}
      <div className="flex flex-wrap gap-2">
        {/* First, so that Enter in the name field saves. */}
        {button("save", "Speichern")}
        {upAfter !== undefined && button("up", "↑", "Nach oben")}
        {downAfter !== undefined && button("down", "↓", "Nach unten")}
        {entry.active
          ? button("deactivate", "Deaktivieren")
          : button("activate", "Reaktivieren")}
        {entry.active &&
          entry.category === "done" &&
          !entry.isDefaultDone &&
          button("default", "Als Erledigt-Status")}
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
