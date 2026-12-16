"use client";

import { useActionState } from "react";
import type { CatalogEntry } from "@/lib/catalogs";
import {
  COLORS,
  ENTRY_NAME_MAX_LENGTH,
  STATUS_CATEGORIES,
  type Catalog,
  type Color,
} from "@/lib/catalogs/rules";
import { Field, Notice, SubmitButton } from "../../../_ui/form";
import { changeEntryAction, createEntryAction } from "./actions";
import { CATEGORY_LABELS, COLOR_LABELS, COLOR_VALUES } from "./labels";

const selectClass = "border-line bg-bg rounded-md border px-3 py-2 text-base";
const smallButton =
  "border-line rounded-md border px-3 py-2 text-sm disabled:opacity-60";

function ColorSelect({ value }: { value?: Color }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>Farbe</span>
      <select name="color" className={selectClass} defaultValue={value}>
        {COLORS.map((color) => (
          <option key={color} value={color}>
            {COLOR_LABELS[color]}
          </option>
        ))}
      </select>
    </label>
  );
}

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
        <label className="flex flex-col gap-1 text-sm">
          <span>Kategorie (bleibt danach fest)</span>
          <select name="category" className={selectClass}>
            {STATUS_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {CATEGORY_LABELS[category]}
              </option>
            ))}
          </select>
        </label>
      )}
      {catalog === "labels" && <ColorSelect />}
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
    <button
      type="submit"
      name="intent"
      value={intent}
      disabled={pending}
      aria-label={`${label}: ${entry.name}`}
      className={smallButton}
      formNoValidate
    >
      {text}
    </button>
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
      {catalog === "labels" && <ColorSelect value={entry.color} />}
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

export function ColorDot({ color }: { color: Color }) {
  return (
    <span
      aria-hidden
      className="inline-block size-3 shrink-0 rounded-full"
      style={{ background: COLOR_VALUES[color] }}
    />
  );
}
