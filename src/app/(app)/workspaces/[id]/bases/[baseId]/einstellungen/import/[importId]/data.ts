import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import type { Actor } from "@/lib/auth/actor";
import {
  listBaseFieldOptions,
  listBaseFields,
  listBasePeople,
  listBaseTables,
} from "@/lib/bases";
import { listBaseMapping, type BaseMappingItem } from "@/lib/import/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { objectKey } from "../form-values";
import { NOTICE_TEXTS } from "../messages";
import type { FieldRow, MappingRow, TableRow } from "./forms";

const ALL = { limit: 100_000, after: null };
/** The types that a new field of a file can get, apart from what the source makes of it. */
export const NEW_TYPES: BaseFieldType[] = [
  "text",
  "long_text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
  "url",
  "email",
];
export const typeChoices = (types: readonly BaseFieldType[]) =>
  types.map((id) => ({ id, name: BASE_FIELD_TYPE_LABELS[id] }));

const NEW = { id: "new", name: "Neu anlegen" };
const SKIP = { id: "skip", name: "Auslassen" };

/** Everything that the source names, with its counterpart and what could take it instead. */
export async function loadMapping(
  actor: Actor,
  baseId: string,
  importId: string,
) {
  const mapping = await listBaseMapping(actor, importId, {
    limit: Number.MAX_SAFE_INTEGER,
    after: null,
  });
  if (mapping.status !== "ok") return null;
  const entries = mapping.items;
  const [tables, people] = await Promise.all([
    listBaseTables(actor, baseId, { limit: 500, after: null }),
    listBasePeople(actor, baseId),
  ]);
  if (!tables) return null;
  const targetsOf = entries.filter((e) => e.kind === "table" && e.target);
  const fields = new Map(
    await Promise.all(
      targetsOf.map(async (entry) => {
        const found = await listBaseFields(actor, baseId, entry.target!, ALL);
        return [entry.source, found?.items ?? []] as const;
      }),
    ),
  );
  const options = new Map<string, { id: string; name: string }[]>();
  for (const entry of entries) {
    if (entry.kind !== "field" || !entry.target) continue;
    const table = targetsOf.find((one) => one.source === entry.table);
    const type = fields
      .get(entry.table!)
      ?.find(({ id }) => id === entry.target)?.type;
    if (!table || (type !== "single_select" && type !== "multi_select")) {
      continue;
    }
    const found = await listBaseFieldOptions(
      actor,
      baseId,
      table.target!,
      entry.target,
      ALL,
    );
    options.set(
      JSON.stringify([entry.table, entry.source]),
      (found?.items ?? [])
        .filter((option) => option.active)
        .map(({ id, name }) => ({ id, name })),
    );
  }

  const row = (
    entry: BaseMappingItem,
    choices: MappingRow["choices"],
  ): MappingRow => ({
    key: objectKey(entry),
    label: entry.name,
    choice: entry.action === "existing" ? entry.target! : entry.action,
    choices,
    notices: entry.notices.map((notice) => NOTICE_TEXTS[notice]),
    type: null,
    types: null,
  });
  const tableRows: TableRow[] = entries
    .filter((e) => e.kind === "table")
    .map((table) => ({
      ...row(table, [
        NEW,
        SKIP,
        ...tables.items.map(({ id, name }) => ({ id, name })),
      ]),
      fields: entries
        .filter((e) => e.kind === "field" && e.table === table.source)
        .map((field): FieldRow => {
          const own = field.type;
          return {
            ...row(field, [
              NEW,
              SKIP,
              ...(fields.get(table.source) ?? []).map(({ id, name, type }) => ({
                id,
                name: `${name} (${BASE_FIELD_TYPE_LABELS[type]})`,
              })),
            ]),
            type: own,
            // A link to a table of the file can only become a link.
            // Without its own type the form would send another one unasked.
            types:
              own === "link"
                ? null
                : typeChoices(
                    own && !NEW_TYPES.includes(own)
                      ? [...NEW_TYPES, own]
                      : NEW_TYPES,
                  ),
            options: entries
              .filter(
                (e) =>
                  e.kind === "option" &&
                  e.table === table.source &&
                  e.field === field.source,
              )
              .map((option) =>
                row(option, [
                  NEW,
                  SKIP,
                  ...(options.get(
                    JSON.stringify([table.source, field.source]),
                  ) ?? []),
                ]),
              ),
          };
        }),
    }));
  const persons = entries
    .filter((e) => e.kind === "person")
    .map((person): MappingRow => ({
      ...row(person, [{ id: "skip", name: "Nicht zuordnen" }]),
      people: {
        scope: { kind: "viewers", at: { placeIds: [baseId] } },
        // The form never gets everybody.
        known: people
          .filter(({ id }) => id === person.target)
          .map(({ id, name }) => ({ id, name })),
      },
    }));

  // What the preview and the result call the ids in values.
  const names = new Map<string, string>([
    ...people.map(({ id, name }) => [id, name] as const),
    ...[...options.values()].flat().map(({ id, name }) => [id, name] as const),
    ...entries
      .filter((e) => e.kind === "person")
      .map((e) => [e.source, e.name] as const),
  ]);
  return {
    version: mapping.version,
    entries,
    tables: tableRows,
    persons,
    tableList: tables.items.map(({ id, name }) => ({ id, name })),
    names,
  };
}
export type Mapping = NonNullable<Awaited<ReturnType<typeof loadMapping>>>;
