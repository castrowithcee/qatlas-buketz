"use client";

import { useState } from "react";
import type { FieldOption } from "@/lib/fields";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  FIELD_TYPES,
  hasOptions,
  type BaseFieldType,
  type FieldType,
} from "@/lib/fields/value";
import { controlClass, Select } from "./choice";
import { NewEntryRow, type Outcome } from "./entry-table";
import { BASE_FIELD_TYPE_ICONS, FIELD_TYPE_LABELS } from "./field-type-labels";
import { NewFieldValues } from "./field-values";
import { Icon } from "./icons";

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

export const typeSign = (type: BaseFieldType) => (
  <Icon name={BASE_FIELD_TYPE_ICONS[type]} className="text-muted size-4" />
);

export const TYPE_OPTIONS = FIELD_TYPES.map((id) => ({
  id,
  name: FIELD_TYPE_LABELS[id],
  sign: typeSign(id),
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
  const [type, setType] = useState<FieldType>(FIELD_TYPES[0]);
  /** The values start empty for the next field. */
  const [added, setAdded] = useState(0);
  return (
    <>
      <FieldTypeNote />
      <NewEntryRow
        maxLength={ENTRY_NAME_MAX_LENGTH}
        taken={taken}
        add={async (form) => {
          const refusal = await add(form);
          if (!refusal) setAdded((count) => count + 1);
          return refusal;
        }}
        onClose={onClose}
      >
        <Select
          label="Typ"
          name="type"
          options={TYPE_OPTIONS}
          value={type}
          onChange={(event) => setType(event.target.value as FieldType)}
        />
        {hasOptions(type) && (
          <div className="w-full">
            <NewFieldValues key={added} />
          </div>
        )}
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
