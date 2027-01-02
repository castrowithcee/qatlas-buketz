import type { Actor } from "@/lib/auth/actor";
import {
  hasOptions,
  listPageFields,
  sameValue,
  type FieldValues,
  type PageField,
} from "@/lib/fields";
import { getPeople } from "@/lib/people";
import { hasWorkspacePermission } from "@/lib/permissions";
import { fieldTexts, formatFieldValue } from "./field-value";
import type { FieldsOfPage } from "./page-fields";

/** What a page needs to show its values of custom fields, and with `offers` to get further ones. */
export async function fieldsOfPage(
  actor: Actor,
  workspaceId: string,
  page: { id: string; customFields: FieldValues },
  offers: false | { managesProject: boolean },
): Promise<FieldsOfPage> {
  const values = page.customFields;
  if (!offers) {
    const known = await knownFields(actor, workspaceId, page.id, [values]);
    return { ...known, values, scopes: [] };
  }
  const [all, managesWorkspace] = await Promise.all([
    listPageFields(actor, page.id),
    hasWorkspacePermission(actor, workspaceId, "workspace_catalog.manage"),
  ]);
  const fields = all?.items ?? [];
  return {
    fields,
    values,
    people: await peopleOf(actor, workspaceId, fields, [values]),
    scopes: [
      ...(offers.managesProject ? ["project" as const] : []),
      ...(managesWorkspace ? ["workspace" as const] : []),
    ],
  };
}

/** Whom the values of these fields name. */
async function peopleOf(
  actor: Actor,
  workspaceId: string,
  fields: PageField[],
  sets: FieldValues[],
) {
  const persons = fields.filter(({ type }) => type === "person");
  const ids = sets.flatMap((values) => persons.map(({ id }) => values[id]));
  const people = await getPeople(
    actor,
    workspaceId,
    ids.filter((id) => typeof id === "string"),
  );
  return people.map(({ id, name }) => ({ id, name }));
}

/** The ids of the fields that have another value. */
export const changedFields = (from: FieldValues, to: FieldValues) =>
  [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(
    (id) => !sameValue(from[id] ?? null, to[id] ?? null),
  );

/** What the reader sees of the fields that the page has or had values of. */
export type KnownFields = {
  /** By name. */
  fields: PageField[];
  people: { id: string; name: string }[];
};

export async function knownFields(
  actor: Actor,
  workspaceId: string,
  pageId: string,
  sets: FieldValues[],
): Promise<KnownFields> {
  const ids = [...new Set(sets.flatMap((values) => Object.keys(values)))];
  if (ids.length === 0) return { fields: [], people: [] };
  const fields =
    (await listPageFields(actor, pageId, { ids, withDeleted: true }))?.items ??
    [];
  return { fields, people: await peopleOf(actor, workspaceId, fields, sets) };
}

/** The value of a field as text; null without one. */
const textOf = (field: PageField, values: FieldValues, people: Known) =>
  formatFieldValue(
    field.type,
    values[field.id] ?? null,
    field.type === "person" ? people : (field.options ?? []),
  );
type Known = KnownFields["people"];

/** What a version holds, of the fields that the reader sees. */
export const fieldTextsOf = (
  { fields, people }: KnownFields,
  values: FieldValues,
) =>
  fields.flatMap((field) => {
    const text = textOf(field, values, people);
    return text === null ? [] : [`${field.name}: ${text}`];
  });

export type FieldChanges = {
  /** By the name of the field. Null: no value. */
  shown: { name: string; before: string | null; after: string | null }[];
  /** Whether there are others that the reader does not see. */
  hidden: boolean;
};

export function fieldChanges(
  { fields, people }: KnownFields,
  from: FieldValues,
  to: FieldValues,
): FieldChanges {
  const changed = changedFields(from, to);
  const seen = fields.filter(({ id }) => changed.includes(id));
  return {
    shown: seen.map((field) => ({
      name: field.name,
      before: textOf(field, from, people),
      after: textOf(field, to, people),
    })),
    hidden: seen.length < changed.length,
  };
}

/** The fields that restoring a version changes, and whether some of its values cannot be chosen any more. */
export function fieldsOfRestoration(
  { fields }: KnownFields,
  now: FieldValues,
  version: FieldValues,
) {
  const changed = changedFields(now, version);
  const restored = new Set<string>();
  let isLess = false;
  for (const id of changed) {
    const field = fields.find((one) => one.id === id);
    const wanted = fieldTexts(version[id] ?? null);
    const kept = fieldTexts(now[id] ?? null);
    const back = !field?.selectable
      ? []
      : !hasOptions(field.type)
        ? wanted
        : wanted.filter(
            (one) =>
              kept.includes(one) ||
              field.options?.some(({ id, active }) => active && id === one),
          );
    if (back.length < wanted.length) isLess = true;
    // As the domain operation does it: what cannot come back at all leaves the value as it is.
    const isKept = back.length === 0 && wanted.length > 0;
    if (field && !isKept && !sameValue(back, kept)) restored.add(id);
  }
  return {
    names: fields.filter(({ id }) => restored.has(id)).map(({ name }) => name),
    isLess,
  };
}
