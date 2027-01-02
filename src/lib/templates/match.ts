import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { createCatalogEntry } from "@/lib/catalogs";
import { createField, createOption } from "@/lib/fields";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import { knownSymbol } from "@/lib/symbols/library";
import type { PartCatalogs, PartField } from "./parts";
import type { Omitted } from "./rules";

/**
 * Finds what the parts of a template name of the workspace among what it has today: the entry itself while it can still
 * be chosen, otherwise one of the same name. Whoever administers the catalogs gets what is missing made anew, for
 * everybody else it stays out. Statuses and task types come in lists, see lists.ts.
 */

type Named = { id: string; name: string };
type NamedField = Named & { type: FieldType };

export const isSameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** The id of the one to take, null when there is none. */
export const findEntry = (
  { id, name }: Named,
  choices: readonly Named[],
): string | null =>
  (
    choices.find((it) => it.id === id) ??
    choices.find((it) => isSameName(it.name, name))
  )?.id ?? null;

/** Of today by the ids in the template, of entries, fields and options alike. */
export type Matched = { ids: Map<string, string>; omitted: Omitted[] };

/** projectId: of the new project, which gets the fields that belonged to the original alone. used: ids that parts name. */
export async function matchCatalogs(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  projectId: string | null,
  { labels, fields }: PartCatalogs,
  used: ReadonlySet<string>,
): Promise<Matched> {
  const ids = new Map<string, string>();
  const omitted: Omitted[] = [];
  const { rows } = await client.query<{
    labels: Named[];
    fields: NamedField[];
  }>(
    `SELECT (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'name', l.name) ORDER BY l.position, l.id), '[]')
               FROM label l WHERE l.workspace_id = $1 AND l.active) AS labels,
            (SELECT COALESCE(json_agg(json_build_object('id', f.id, 'name', f.name, 'type', f.type)
                                      ORDER BY f.created_at, f.id), '[]')
               FROM field_definition f
              WHERE f.workspace_id = $1 AND f.project_id IS NULL AND NOT f.archived) AS fields`,
    [workspaceId],
  );
  const now = rows[0]!;

  for (const label of labels) {
    const { name, color } = label;
    let id = findEntry(label, now.labels);
    if (id === null) {
      const missing = { catalog: "labels" as const, name, color };
      const made = await createCatalogEntry(actor, workspaceId, missing);
      id = made.status === "created" ? made.entry.id : null;
    }
    if (id === null) omitted.push({ kind: "label", name });
    else ids.set(label.id, id);
  }

  for (const { options, isOwn, ...field } of fields) {
    const { name, description, type } = field;
    const known = isOwn
      ? null
      : findEntry(
          field,
          now.fields.filter((it) => it.type === type),
        );
    const made = known
      ? null
      : await createField(actor, workspaceId, {
          ...{ name, description, type },
          projectId: isOwn ? projectId : null,
        });
    const id = known ?? (made?.status === "created" ? made.field.id : null);
    if (id === null) {
      omitted.push({ kind: "field", name });
      continue;
    }
    ids.set(field.id, id);
    const choices = known ? await selectOptions(client, known) : [];
    for (const option of options) {
      // An option that nobody uses any more may have been taken out of the field on purpose.
      if (known && !used.has(option.id)) continue;
      let next = findEntry(option, choices);
      if (next === null) {
        const { name: optionName, color, icon } = option;
        const added = await createOption(actor, workspaceId, id, {
          ...{ name: optionName, color, icon: knownSymbol(icon ?? null) },
        });
        next = added.status === "created" ? added.option.id : null;
      }
      if (next === null) omitted.push({ kind: "option", name: option.name });
      else ids.set(option.id, next);
    }
  }
  return { ids, omitted };
}

async function selectOptions(
  client: PoolClient,
  fieldId: string,
): Promise<Named[]> {
  const { rows } = await client.query<Named>(
    "SELECT id, name FROM field_option WHERE definition_id = $1 AND active ORDER BY position, id",
    [fieldId],
  );
  return rows;
}

/** Null for a value of which nothing is left. */
export function valueWithIds(
  type: FieldType,
  value: FieldValue,
  ids: ReadonlyMap<string, string>,
): FieldValue {
  if (type === "single_select") return ids.get(String(value)) ?? null;
  if (type !== "multi_select" || !Array.isArray(value)) return value;
  const options = [...new Set(value.flatMap((id) => ids.get(id) ?? []))];
  return options.length > 0 ? options : null;
}

export const fieldsWithIds = (
  fields: readonly PartField[],
  ids: ReadonlyMap<string, string>,
): PartField[] => {
  const next = new Map<string, PartField>();
  for (const field of fields) {
    const id = ids.get(field.id);
    const value = valueWithIds(field.type, field.value, ids);
    // Two fields of one name can have become the same one.
    if (id && value !== null && !next.has(id)) {
      next.set(id, { id, type: field.type, value });
    }
  }
  return [...next.values()];
};

export const entriesWithIds = (
  entries: readonly string[],
  ids: ReadonlyMap<string, string>,
): string[] => [...new Set(entries.flatMap((id) => ids.get(id) ?? []))];
