import type { PageArchiveManifest } from "@/lib/export/page-format";
import type { SelectableField } from "@/lib/fields/page-values";
import { checkFieldValue } from "@/lib/fields/value";
import { sameValue, type FieldValues } from "@/lib/fields/values";
import { byName } from "../mapping";

/**
 * What the values of custom fields in an archive of pages are in Qatlas One. Like a label, a field goes to the one of the
 * same name, which also has to be of the same type, and an option to the one of its name. Nothing is created for one
 * that has no counterpart. Without database access.
 */

export type SourceField = NonNullable<
  PageArchiveManifest["pages"][number]["fields"]
>[number];

export const DROPPED_FIELD_REASONS = [
  /** An archive names no people. */
  "person",
  "no_field",
  "no_option",
  "invalid",
] as const;
/** A value, or some options of one, without a counterpart. */
export type DroppedField = {
  name: string;
  reason: (typeof DROPPED_FIELD_REASONS)[number];
  /** The names of those that are missing. */
  options: string[];
};

export type MappedFields = {
  /** By id of the field. */
  values: FieldValues;
  dropped: DroppedField[];
  /** The fields that the archive has a value of, but does not say which. */
  untold: Set<string>;
};

const LONGEST_NAME = 200;
/** Foreign text for one line. */
const shown = (name: string) =>
  name
    .slice(0, LONGEST_NAME)
    .toWellFormed()
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();

export function mapFields(
  source: readonly SourceField[],
  fields: readonly SelectableField[],
): MappedFields {
  const values: FieldValues = {};
  const dropped: DroppedField[] = [];
  const untold = new Set<string>();
  const finders = new Map<string, (name: string) => string | null>();
  for (const { name, type, value } of source) {
    const drop = (reason: DroppedField["reason"], options: string[] = []) =>
      dropped.push({ name: shown(name), reason, options: options.map(shown) });
    if (!finders.has(type)) {
      finders.set(type, byName(fields.filter((field) => field.type === type)));
    }
    const field = fields.find(({ id }) => id === finders.get(type)!(name));
    // Two of the source of the same name: the first one counts.
    if (!field || field.id in values || untold.has(field.id)) {
      drop(type === "person" ? "person" : "no_field");
      continue;
    }
    if (type === "person" || value === null) {
      drop(type === "person" ? "person" : "invalid");
      untold.add(field.id);
      continue;
    }
    let raw: unknown = value;
    let missing: string[] = [];
    if (field.type === "single_select" || field.type === "multi_select") {
      const names = [value].flat().map(String);
      const optionOf = byName(field.options);
      const ids = names.flatMap((option) => optionOf(option) ?? []);
      missing = names.filter((option) => optionOf(option) === null);
      raw =
        field.type === "multi_select" ? [...new Set(ids)] : (ids[0] ?? null);
    }
    const checked = checkFieldValue(field.type, raw, {
      optionIds: new Set(field.options.map(({ id }) => id)),
      accountIds: new Set(),
    });
    const isTaken = checked.ok && checked.value !== null;
    if (isTaken) values[field.id] = checked.value;
    else untold.add(field.id);
    if (missing.length > 0) drop("no_option", missing);
    else if (!isTaken) drop("invalid");
  }
  return { values, dropped, untold };
}

/**
 * What the source says about the fields of a page that is there, null for one that has to be empty. As with labels it
 * says so of every field that it does not name, but not of one that the page could not get a value of here.
 */
export function wantedFields(
  { values, untold }: MappedFields,
  now: FieldValues,
  fields: readonly SelectableField[],
): FieldValues {
  const selectable = new Set(fields.map(({ id }) => id));
  const gone = Object.keys(now).filter(
    (id) => selectable.has(id) && !(id in values) && !untold.has(id),
  );
  return {
    ...values,
    ...Object.fromEntries(gone.map((id) => [id, null])),
  };
}

/** Those of the fields in `wanted` that have another value now. */
export const differingFields = (
  wanted: FieldValues,
  now: FieldValues,
): string[] =>
  Object.keys(wanted)
    .filter((id) => !sameValue(wanted[id] ?? null, now[id] ?? null))
    .sort();

/** The values of these fields as the text of a difference. */
export const fieldText = (ids: readonly string[], values: FieldValues) =>
  JSON.stringify(Object.fromEntries(ids.map((id) => [id, values[id] ?? null])));
