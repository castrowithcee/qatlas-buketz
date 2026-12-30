"use client";

import type { FieldOption } from "@/lib/fields";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import { FIELD_TYPES, type FieldType } from "@/lib/fields/value";
import { controlClass, Select } from "./choice";
import { NewEntryRow, type Outcome } from "./entry-table";
import { FIELD_TYPE_LABELS } from "./field-type-labels";

/** What every table of fields shares. */

export const FIELD_WORDS = {
  off: "Archivieren",
  on: "Zurückholen",
  note: "archiviert",
  hide: "Archivierte ausblenden",
};

export type FieldSearch = { query: string; type: FieldType | "" };

export const NO_SEARCH: FieldSearch = { query: "", type: "" };

/** For the `filter` of an `EntryTable`; undefined while nothing is searched for. */
export function fieldFilter({ query, type }: FieldSearch) {
  const wanted = query.trim().toLowerCase();
  if (!wanted && !type) return undefined;
  return (field: { name: string; description: string; type: FieldType }) =>
    (!type || field.type === type) &&
    `${field.name}\n${field.description}`.toLowerCase().includes(wanted);
}

export const TYPE_OPTIONS = FIELD_TYPES.map((id) => ({
  id,
  name: FIELD_TYPE_LABELS[id],
}));

export function FieldSearchBar({
  search,
  onChange,
}: {
  search: FieldSearch;
  onChange: (search: FieldSearch) => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2 noscript:hidden">
      <input
        type="search"
        aria-label="Felder suchen"
        placeholder="Name oder Beschreibung"
        value={search.query}
        onChange={(event) => onChange({ ...search, query: event.target.value })}
        className={`${controlClass} flex-1 basis-40`}
      />
      <Select
        label="Typ"
        hideLabel
        empty="Alle Typen"
        options={TYPE_OPTIONS}
        value={search.type}
        onChange={(event) =>
          onChange({ ...search, type: event.target.value as FieldType | "" })
        }
      />
    </div>
  );
}

export const FieldTypeNote = () => (
  <p className="text-muted text-sm">
    Den Typ änderst du später nur durch Umwandeln, ein Personenfeld gar nicht.
  </p>
);

/** The row of a new field with an open name and type. */
export function NewFieldRow({
  taken,
  add,
  onClose,
}: {
  taken: string[];
  add: (form: FormData) => Outcome;
  onClose: () => void;
}) {
  return (
    <>
      <FieldTypeNote />
      <NewEntryRow
        maxLength={ENTRY_NAME_MAX_LENGTH}
        taken={taken}
        add={add}
        onClose={onClose}
      >
        <Select label="Typ" name="type" options={TYPE_OPTIONS} />
      </NewEntryRow>
    </>
  );
}

/** What the sheet of a row shows, for reading without JavaScript. */
export function FieldNoScript({
  description,
  options,
  more,
}: {
  description: string;
  options: FieldOption[];
  more?: string;
}) {
  const listed = options
    .map(({ name, active }) => (active ? name : `${name} (deaktiviert)`))
    .join(", ");
  const text = [description, listed && `Optionen: ${listed}`, more]
    .filter(Boolean)
    .join("\n");
  if (!text) return null;
  return (
    <noscript>
      <span className="text-muted block text-[0.8125rem] font-normal break-words whitespace-pre-wrap">
        {text}
      </span>
    </noscript>
  );
}
