import { entryName } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import type { EntryField } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/types";
import type { AppEntry, AppFile, AppOption, AppValue } from "@/lib/apps";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import type { AppFields } from "./data";

/**
 * The values of an app tell their options, people and links themselves, while the parts of the bases look them up in
 * the table. Here they become what those take, so that a value reads the same everywhere.
 */

type Told = AppValue | { name: string | null };
const isObject = (value: Told) => typeof value === "object";
const isOption = (value: Told): value is AppOption =>
  isObject(value) && "color" in value;
const isFile = (value: Told): value is AppFile =>
  isObject(value) && "contentType" in value;
const itemsOf = (value: Told | Told[] | null | undefined): Told[] =>
  value === undefined || value === null ? [] : [value].flat();
const idOf = (value: Told) =>
  typeof value !== "object" ? value : "id" in value ? value.id : value.name;

/**
 * The field as one whose values are what they read as, with the options that these name and those that can be chosen.
 * Null for one that is not shown.
 */
export function shownField(
  id: string,
  fields: AppFields,
  values: Told[] = [],
): EntryField | null {
  const field = fields[id];
  if (!field) return null;
  const options = new Map(
    values
      .filter(isOption)
      .map((option) => [option.id, { ...option, active: false }]),
  );
  // In their order, in front of one that is only still there.
  const offered = (field.options ?? []).map((option) => {
    options.delete(option.id);
    return { ...option, active: true };
  });
  return {
    id,
    name: field.name,
    type:
      field.valueType ??
      // Nothing of it is told, so it has no value either.
      (field.type === "lookup" || field.type === "formula"
        ? "text"
        : field.type),
    format: field.format ?? null,
    options: [...offered, ...options.values()] as EntryField["options"],
    description: "",
    required: false,
    defaultValue: null,
    reads: null,
  };
}

export const peopleIn = (values: Told[]): BasePerson[] =>
  values.flatMap((value) =>
    typeof value === "object" &&
    "id" in value &&
    !isOption(value) &&
    !isFile(value)
      ? [{ id: value.id, name: value.name, member: true }]
      : [],
  );

export type ShownEntry = {
  /** As the app tells it, with what a change of it is based on. */
  told: AppEntry;
  entry: BaseEntry;
  /** Those that were asked for, in the same order. */
  fields: EntryField[];
  people: BasePerson[];
};

export function shownEntry(
  told: AppEntry,
  fieldIds: string[],
  fields: AppFields,
): ShownEntry {
  const { id, name, values } = told;
  const entry: BaseEntry = {
    id,
    tableId: "",
    name,
    values: {},
    links: {},
    files: {},
    version: 0,
  };
  const shown = fieldIds.flatMap((fieldId) => {
    const value = values[fieldId];
    const items = itemsOf(value);
    const field = shownField(fieldId, fields, items);
    if (!field) return [];
    if (field.type === "link") {
      entry.links![fieldId] = {
        targets: items.map((one) => ({ id: "", name: String(one) })),
        hidden: 0,
      };
    }
    if (field.type === "file") {
      entry.files![fieldId] = {
        files: items.filter(isFile).map((file) => ({
          ...file,
          // Another content nearly always has another size, and a browser asks again then.
          version: file.size,
          // No other one is told.
          scanStatus: "clean",
        })),
        hidden: 0,
        unavailable: 0,
      };
    }
    if (items.length > 0) {
      entry.values[fieldId] = (
        Array.isArray(value) ? items.map(idOf) : idOf(items[0]!)
      ) as BaseEntry["values"][string];
    }
    return [field];
  });
  return {
    told,
    entry,
    fields: shown,
    people: peopleIn(Object.values(values).flatMap(itemsOf)),
  };
}

/** What an entry is called: its first field as that reads, else what the app tells. */
export function nameOf({ entry, fields, people }: ShownEntry): string {
  const [first] = fields;
  return first && entry.values[first.id] !== undefined
    ? entryName(entry, fields, people)
    : entry.name || "Ohne Namen";
}
