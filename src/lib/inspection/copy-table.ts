import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import {
  changeBaseFieldOption,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  getBaseTable,
  isCutShort,
  listBaseFields,
  MAX_WRITTEN_ENTRIES,
  writeBaseEntries,
  type NumberFormat,
} from "@/lib/bases";
import { readSingleTable } from "@/lib/export/base";
import {
  hasOptions,
  holdsNoValue,
  type BaseFieldType,
} from "@/lib/fields/value";
import {
  mapValue,
  valueContext,
  type MappedId,
  type MappedValue,
} from "@/lib/import/bases/compare";
import type { SourceField, SourceValue } from "@/lib/import/bases/format";
import {
  newTexts,
  resolveBaseMapping,
  type BaseDecision,
  type FieldPlan,
  type TablePlan,
} from "@/lib/import/bases/mapping";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { knownSymbol } from "@/lib/symbols/library";
import { hideOtherPrivatePlaces } from "./access";
import { Copying, Refused, refusalOf, type CopyInspectedResult } from "./copy";
import {
  descriptionForCopy,
  descriptionTargets,
  type CopyOmission,
} from "./copy-content";

/** All of a copy is written in one transaction, which holds up whoever changes that base. */
export const COPY_MAX_ENTRIES = 5_000;
/** Of the values and descriptions, which are in memory until they are written. */
const MAX_CHARACTERS = 20_000_000;

/**
 * A table with its fields, options, entries and their descriptions, as a new table behind the others of a
 * base of the team that the actor manages. Its values are what an import would make of them: links and
 * the names of files stay as text, results of formulas and lookups as fixed values. Comments and files
 * stay out, a file is copied by itself. So does everything from other personal places, also what the actor
 * sees there.
 */
export function copyInspectedTable(
  actor: Actor,
  inspectionId: string,
  tableId: string,
  baseId: string,
): Promise<CopyInspectedResult> {
  const target = { kind: "base" as const, id: baseId };
  return new Copying(actor, inspectionId, target).run(async (copying) => {
    const { entryId, value } = await copying.read(
      { kind: "base_table", id: tableId },
      (client) => readTable(actor, client, tableId),
    );
    const { plan, context, entries, omitted } = value;
    const instance = readAuthEnv().publicUrl;
    const keeps = await copying.keeps(
      entries.flatMap(({ description }) =>
        descriptionTargets(description, instance),
      ),
    );
    const mapped = entries.map((entry) => {
      const copy = descriptionForCopy(entry.description, { instance, keeps });
      const values = new Map<string, MappedValue>();
      for (const [id, field] of plan.fields) {
        const found = mapValue(field, entry.values[id] ?? null, context);
        for (const { reason } of found.exceptions) {
          omitted.add(reason === "not_mapped" ? "people" : "values");
        }
        values.set(id, found.value ?? null);
      }
      copy.omitted.forEach((one) => omitted.add(one));
      return { description: copy.description, values };
    });
    const id = await copying.write(entryId, [], (client) =>
      withoutMentions(client, () => writeTable(actor, baseId, plan, mapped)),
    );
    return { status: "copied", id, omitted: [...omitted] };
  });
}

/** What fixed values the results of a formula or a lookup become, null where only a text can hold them. */
function resultType({
  type,
  formula,
  lookup,
}: SourceField): BaseFieldType | null {
  const isNumber = ["count", "sum", "average"].includes(
    lookup?.aggregation ?? "",
  );
  const result = isNumber
    ? "number"
    : lookup && lookup.aggregation !== "list"
      ? lookup.type
      : formula != null && type;
  return result === "number" || result === "date" || result === "checkbox"
    ? result
    : null;
}

async function readTable(actor: Actor, client: PoolClient, tableId: string) {
  const at = await client.query<{ baseId: string; workspaceId: string }>(
    `SELECT base_id AS "baseId", workspace_id AS "workspaceId" FROM base_table WHERE id = $1`,
    [tableId],
  );
  const { baseId, workspaceId } = at.rows[0] ?? {};
  if (!baseId) return null;
  await hideOtherPrivatePlaces(client, baseId);
  const table = await getBaseTable(actor, baseId, tableId);
  if (!table) return null;
  if (table.entryCount > COPY_MAX_ENTRIES) throw new Refused("too_large");

  const found = await readSingleTable(actor, table);
  // A button is no data. A formula is for people here, so it has the names of its fields.
  const fields = found.fields.flatMap(({ field, source }) =>
    holdsNoValue(field.type)
      ? []
      : field.formula
        ? { ...source, formula: field.formula.text }
        : source,
  );
  const omitted = new Set<CopyOmission>();
  const entries: {
    description: string;
    values: Record<string, SourceValue>;
  }[] = [];
  let characters = 0;
  const isLookup = new Set(
    fields.flatMap(({ id, lookup }) => (lookup ? id : [])),
  );
  const isFile = new Set(
    fields.flatMap(({ id, type }) => (type === "file" ? id : [])),
  );
  const people = new Set<string>();
  const files = new Map<string, string>();
  const personFields = fields.filter(({ type }) =>
    ["person", "created_by", "updated_by"].includes(type),
  );
  for await (const { entry, source } of found.entries) {
    const { description, attachments } = entry;
    const { values, hidden = {} } = source;
    characters += JSON.stringify(values).length + description.length;
    if (characters > MAX_CHARACTERS) throw new Refused("too_large");
    for (const { id } of personFields) {
      if (typeof values[id] === "string") people.add(values[id]);
    }
    for (const { files: some } of Object.values(entry.files ?? {})) {
      for (const { id, name } of some) files.set(id, name);
    }
    // A number or a list of only a part would look like all of it.
    for (const id of Object.keys(hidden))
      if (isLookup.has(id)) delete values[id];
    if (attachments.files.length + attachments.hidden > 0) {
      omitted.add("attachments");
    }
    for (const id of Object.keys(hidden)) {
      omitted.add(isFile.has(id) ? "attachments" : "links");
    }
    if (isCutShort(entry)) omitted.add("calculations");
    entries.push({ description, values });
  }
  if (files.size > 0) omitted.add("attachments");
  const { rows: commented } = await client.query(
    `SELECT 1 FROM base_comment c JOIN base_entry e ON e.id = c.entry_id
      WHERE e.table_id = $1 AND c.deleted_at IS NULL LIMIT 1`,
    [tableId],
  );
  if (commented.length > 0) omitted.add("comments");
  for (const field of fields) {
    const { required, defaultValue, link, lookup, sourceType } = field;
    if (required || defaultValue != null) omitted.add("defaults");
    if (link) omitted.add("links_as_text");
    if (lookup || sourceType) omitted.add("results");
    // Something that they depend on is hidden, and with it every result.
    const isHidden =
      lookup?.aggregation === null ||
      (sourceType === "formula" && field.formula == null);
    if (isHidden) omitted.add("links");
  }

  const ids = [...people];
  const members = await client.query<{ id: string }>(
    "SELECT user_id AS id FROM workspace_member WHERE workspace_id = $1 AND user_id = ANY ($2::uuid[]) AND NOT app.is_agent_account(user_id)",
    [workspaceId, ids],
  );
  const decisions = fields.flatMap((field): BaseDecision | [] => {
    const type = resultType(field);
    const { id: source } = field;
    return type
      ? {
          ...{ kind: "field", table: tableId, field: null, source },
          ...{ action: "new", target: null, type },
        }
      : [];
  });
  // Each account stands for itself, whatever others are called.
  const asIds = (list: string[]) => list.map((id) => ({ id, name: id }));
  const plan = resolveBaseMapping(
    {
      tables: [
        {
          ...{ id: tableId, name: table.name, description: table.description },
          ...{ fields, entryCount: entries.length },
        },
      ],
      persons: asIds(ids),
    },
    decisions,
    {
      tables: [],
      persons: asIds(members.rows.map(({ id }) => id)),
      origins: new Map(),
    },
  );
  const context = valueContext(plan, {
    persons: ids.map((id) => ({ id, name: found.people.get(id)! })),
    files: Array.from(files, ([id, name]) => ({ id, name })),
  });
  return { plan: plan.tables.get(tableId)!, context, entries, omitted };
}

const formatOf = ({ type, source }: FieldPlan) =>
  type === "number" ? ((source.format ?? null) as NumberFormat | null) : null;

/** What the operations answer once checkPlace has let the actor in. */
function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
): Extract<T, { status: S }> {
  if (result.status !== status) throw new Refused(refusalOf(result.status));
  return result as Extract<T, { status: S }>;
}

async function writeTable(
  actor: Actor,
  baseId: string,
  { source, fields, nameField }: TablePlan,
  entries: { description: string; values: Map<string, MappedValue> }[],
): Promise<string> {
  const textsOf = (field: FieldPlan) => {
    const { name, description } = newTexts(field.source);
    return { name, description, type: field.type, format: formatOf(field) };
  };
  const { name, description } = newTexts(source);
  const { table } = done(
    await createBaseTable(actor, baseId, {
      ...{ name, description },
      firstField:
        nameField === null ? undefined : textsOf(fields.get(nameField)!),
    }),
    "created",
  );
  const first = await listBaseFields(actor, baseId, table.id, {
    limit: 1,
    after: null,
  });
  /** The copies of fields and options by the ids of these. */
  const copies = new Map<string, string>();
  const inactive: { fieldId: string; id: string; version: number }[] = [];
  for (const [id, field] of fields) {
    const fieldId =
      id === nameField
        ? first!.items[0]!.id
        : done(
            await createBaseField(actor, baseId, table.id, textsOf(field)),
            "created",
          ).field.id;
    copies.set(id, fieldId);
    if (!hasOptions(field.type)) continue;
    for (const { source: option } of field.options.values()) {
      const { option: copy } = done(
        await createBaseFieldOption(actor, baseId, table.id, fieldId, {
          name: option.name,
          color: option.color ?? "gray",
          icon: knownSymbol(option.icon ?? null),
        }),
        "created",
      );
      copies.set(option.id, copy.id);
      if (option.active === false) {
        inactive.push({ fieldId, id: copy.id, version: copy.version });
      }
    }
  }

  const copyOf = (id: MappedId) =>
    typeof id === "string" ? id : copies.get(id.originId)!;
  const inTeam = (value: MappedValue) =>
    Array.isArray(value)
      ? value.map(copyOf)
      : typeof value === "object" && value !== null
        ? copyOf(value)
        : value;
  for (let at = 0; at < entries.length; at += MAX_WRITTEN_ENTRIES) {
    const { results } = done(
      await writeBaseEntries(
        actor,
        baseId,
        table.id,
        entries
          .slice(at, at + MAX_WRITTEN_ENTRIES)
          .map(({ description, values }) => ({
            description,
            values: Object.fromEntries(
              Array.from(values, ([id, value]) => [
                copies.get(id)!,
                inTeam(value),
              ]),
            ),
          })),
      ),
      "written",
    );
    if (results.some((result) => !("id" in result))) {
      throw new Refused("try_again");
    }
  }
  // Only now, as no entry takes an inactive one.
  for (const { fieldId, id, version } of inactive) {
    done(
      await changeBaseFieldOption(actor, baseId, table.id, fieldId, id, {
        version,
        active: false,
      }),
      "changed",
    );
  }
  return table.id;
}
