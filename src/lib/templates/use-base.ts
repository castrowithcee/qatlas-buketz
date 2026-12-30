import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { changeBaseAutomation, createBaseAutomation } from "@/lib/automations";
import {
  arrangeBaseDiagram,
  changeBase,
  changeBaseField,
  createBase,
  createBaseField,
  createBaseTable,
  createOwnBase,
  insertBaseFieldOptions,
  insertSharedBaseView,
  resolveAllBaseOptions,
  type BaseField,
  type NewBaseFieldLink,
  type NewBaseFieldLookup,
} from "@/lib/bases";
import { lockFormulas } from "@/lib/bases/formula-store";
import { fieldMoves } from "@/lib/import/bases/plan";
import { addSymbol } from "@/lib/symbols";
import {
  asText,
  dependsOn,
  isDeciding,
  namesAny,
  omittedField,
  omittedView,
  readsOf,
  withIds,
  withReaders,
} from "./base-structure";
import type {
  AppPart,
  BasePart,
  EntriesPart,
  PartBaseField,
  PartBaseRule,
  PartBaseTable,
} from "./parts";
import type { Omitted } from "./rules";
import { UUID } from "./shared";
import { releaseUsed, type UsedCopies } from "./use";
import { addApps } from "./use-apps";
import { addEntries } from "./use-entries";
import type { CreatedPlace, PlaceUseRefusal } from "./use-place";
import { ruleName } from "./views-and-rules";

/**
 * Making a new base of a template, inside the transaction of createPlace. Every table, field and rule is made with the
 * operations that people use, so a template cannot hold anything that these refuse. What depends on another base stays
 * only while the actor may change that one. For its entries see use-entries.ts, for its apps use-apps.ts.
 */

type Placed = { table: PartBaseTable; field: PartBaseField };
type NewBase = {
  client: PoolClient;
  actor: Actor;
  workspaceId: string;
  baseId: string;
  tables: PartBaseTable[];
  /** By the ids in the template those in the base. */
  ids: Map<string, string>;
  /** Fields that come as texts. */
  gone: Set<string>;
  omitted: Omitted[];
};

/** Nothing refuses it in a base that is new and belongs to the actor. */
function must<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
): Extract<T, { status: S }> {
  if (result.status !== status) {
    throw new Error(`The base was not filled: ${result.status}`);
  }
  return result as Extract<T, { status: S }>;
}

export async function createBaseOf(
  client: PoolClient,
  actor: Actor,
  {
    workspaceId,
    name,
    personal,
    base: { id: baseId, symbol, base: content },
    apps,
    entries,
    copies,
  }: {
    workspaceId: string;
    name: string;
    personal: boolean;
    /** Has the id of the new one. */
    base: BasePart;
    apps: AppPart[];
    entries: EntriesPart[];
    copies: UsedCopies;
  },
): Promise<CreatedPlace | PlaceUseRefusal> {
  const made = await (personal ? createOwnBase : createBase)(
    actor,
    workspaceId,
    { name, description: content.description },
    baseId,
  );
  if (made.status === "forbidden" || made.status === "not_found") {
    return { status: made.status };
  }
  const { base } = must(made, "created");
  const { version } = base;
  const { tables, timeZone } = content;
  if (timeZone !== null && timeZone !== base.timeZone) {
    must(await changeBase(actor, baseId, { version, timeZone }), "changed");
  }
  if (symbol) {
    const image = symbol.image?.content ?? null;
    await addSymbol(actor, { kind: "base", id: baseId }, symbol, image);
  }
  await lockFormulas(client, baseId);
  const at: NewBase = {
    ...{ client, actor, workspaceId, baseId, tables },
    ids: new Map(),
    gone: withReaders(tables, await closedLinks(client, workspaceId, tables)),
    omitted: [],
  };
  await addTables(at);
  await addLinks(at);
  await addCalculated(at);
  const count = await addEntries(at, entries, copies);
  // Else they came with the entries.
  if (entries.length === 0) await releaseUsed(client, copies, baseId);
  await finishFields(at);
  await addViews(at);
  await arrange(at, content.diagram);
  for (const rule of content.rules) {
    const isLost = namesAny(rule, at.gone);
    const id = isLost ? null : await addRule(at, withIds(rule, at.ids));
    if (id) at.ids.set(rule.id, id);
    else at.omitted.push({ kind: "rule", name: ruleName(rule) });
  }
  await addApps(at, apps);
  return {
    status: "created",
    ...{ kind: "base", id: baseId, omitted: at.omitted },
    ...{ entries: count, tasks: 0, pages: 0 },
    files: copies.own.length + copies.outside.length,
  };
}

/** The fields that link to a table outside of the template which the actor may not change. */
async function closedLinks(
  client: PoolClient,
  workspaceId: string,
  tables: PartBaseTable[],
): Promise<string[]> {
  const own = new Set(tables.map(({ id }) => id));
  const outside = tables
    .flatMap(({ fields }) => fields)
    .filter(({ link }) => link?.tableId && !own.has(link.tableId));
  if (outside.length === 0) return [];
  const { rows } = await client.query<{ id: string }>(
    `SELECT t.id FROM base_table t JOIN base b ON b.id = t.base_id
      WHERE t.id = ANY ($1::uuid[]) AND b.workspace_id = $2 AND b.archived_at IS NULL
        AND app.base_refusal(b.id) IS NULL AND app.has_place_permission(b.id, 'project.edit')`,
    [outside.map(({ link }) => link!.tableId), workspaceId],
  );
  const open = new Set(rows.map(({ id }) => id));
  return outside
    .filter(({ link }) => !open.has(link!.tableId!))
    .map(({ id }) => id);
}

/** All fields but the first ones, which come with their tables. */
const others = ({ tables }: NewBase): Placed[] =>
  tables.flatMap((table) =>
    table.fields.slice(1).map((field) => ({ table, field })),
  );
const isCalculated = ({ lookup, formula }: PartBaseField) =>
  lookup !== undefined || formula !== undefined;

/** Null when the base does not take it. */
async function addField(
  { actor, baseId, ids }: NewBase,
  { table, field }: Placed,
  more: {
    link?: NewBaseFieldLink;
    lookup?: NewBaseFieldLookup;
    formula?: { stored: string };
  } = {},
): Promise<BaseField | null> {
  const { name, description, type, format, label } = field;
  const made = await createBaseField(actor, baseId, ids.get(table.id)!, {
    ...{ name, description, type, format, label },
    ...more,
  });
  if (made.status !== "created") return null;
  ids.set(field.id, made.field.id);
  return made.field;
}

async function addText(at: NewBase, { table, field }: Placed): Promise<void> {
  if (!(await addField(at, { table, field: asText(field) }))) {
    throw new Error("A field was not made");
  }
  at.gone.add(field.id);
  at.omitted.push(omittedField(table, field));
}

/** The tables with everything that depends on nothing else. */
async function addTables(at: NewBase): Promise<void> {
  const { client, actor, workspaceId, baseId, tables, ids, gone } = at;
  for (const { id, name, description, fields } of tables) {
    const first = fields[0]!;
    const { table } = must(
      await createBaseTable(actor, baseId, {
        ...{ name, description },
        firstField: {
          ...{ name: first.name, description: first.description },
          ...{ type: first.type, format: first.format ?? null },
        },
      }),
      "created",
    );
    ids.set(id, table.id);
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM base_field WHERE table_id = $1",
      [table.id],
    );
    ids.set(first.id, rows[0]!.id);
  }
  for (const placed of others(at)) {
    const { field } = placed;
    if (gone.has(field.id)) await addText(at, placed);
    else if (!field.link && !isCalculated(field)) {
      if (!(await addField(at, placed))) {
        throw new Error("A field was not made");
      }
    }
  }
  for (const { id: before, fields } of tables) {
    const tableId = ids.get(before)!;
    for (const { id, options = [] } of fields) {
      if (options.length === 0) continue;
      const field = { id: ids.get(id)!, tableId };
      const made = await insertBaseFieldOptions(
        client,
        workspaceId,
        baseId,
        field,
        options,
      );
      for (const [i, option] of options.entries()) ids.set(option.id, made[i]!);
    }
  }
}

/** Once all tables are there. Both sides of a link come at once. */
async function addLinks(at: NewBase): Promise<void> {
  const { ids } = at;
  const fields = new Map(
    others(at).map(({ field }) => [field.id, field] as const),
  );
  for (const placed of others(at)) {
    const { id, link } = placed.field;
    if (!link || ids.has(id)) continue;
    const { kind, multiple, tableId, otherId } = link;
    const other = otherId === null ? undefined : fields.get(otherId);
    const made = await addField(at, placed, {
      link:
        kind !== "entry"
          ? { kind, multiple }
          : {
              ...{ kind, multiple, tableId: ids.get(tableId!) ?? tableId! },
              ...(other?.link && {
                otherSide: { name: other.name, multiple: other.link.multiple },
              }),
            },
    });
    if (!made) await addText(at, placed);
    else if (other?.link) ids.set(other.id, made.link!.target!.fieldId!);
  }
}

/** Lookups and formulas, each once all that it reads is there. */
async function addCalculated(at: NewBase): Promise<void> {
  const { ids, gone } = at;
  const all = new Set(others(at).map(({ field }) => field.id));
  let open = others(at).filter(({ field }) => !ids.has(field.id));
  while (open.length > 0) {
    const ready = open.filter(({ field }) =>
      [...readsOf(field)].every((id) => !all.has(id) || ids.has(id)),
    );
    if (ready.length === 0) throw new Error("Fields read each other");
    for (const placed of ready) {
      const { lookup, formula } = placed.field;
      const isLost = namesAny([lookup, formula], gone);
      const made =
        !isLost &&
        (await addField(
          at,
          placed,
          lookup
            ? { lookup: newLookup(lookup, ids) }
            : { formula: { stored: withIds(formula!, ids) } },
        ));
      if (!made) await addText(at, placed);
    }
    open = open.filter(({ field }) => !ids.has(field.id));
  }
}

function newLookup(
  { linkId, aggregation, fieldId }: NonNullable<PartBaseField["lookup"]>,
  ids: ReadonlyMap<string, string>,
): NewBaseFieldLookup {
  const linkFieldId = ids.get(linkId)!;
  return aggregation === "count"
    ? { linkFieldId, aggregation }
    : { linkFieldId, aggregation, fieldId: ids.get(fieldId!) ?? fieldId! };
}

/** The order of the fields, what they demand and their defaults, and the description of the other side of a link. */
async function finishFields(at: NewBase): Promise<void> {
  const { client, actor, baseId, tables, ids, gone } = at;
  const { rows } = await client.query<{
    id: string;
    tableId: string;
    version: number;
  }>(
    `SELECT id, table_id AS "tableId", version FROM base_field WHERE base_id = $1 ORDER BY position, id`,
    [baseId],
  );
  for (const table of tables) {
    const tableId = ids.get(table.id)!;
    const now = rows.filter((row) => row.tableId === tableId);
    const moves = new Map(
      fieldMoves(
        now.map(({ id }) => id),
        table.fields.map(({ id }) => ids.get(id)!),
      ).map(({ id, after }) => [id, after]),
    );
    for (const before of table.fields) {
      const field = gone.has(before.id) ? asText(before) : before;
      const { required, defaultValue, description, link } = field;
      const id = ids.get(field.id)!;
      const change = {
        ...(moves.has(id) && { after: moves.get(id) }),
        ...(required && { required }),
        ...(defaultValue !== null && {
          defaultValue: withIds(defaultValue, ids),
        }),
        ...(link?.otherId && description !== "" && { description }),
      };
      if (Object.keys(change).length === 0) continue;
      const { version } = now.find((row) => row.id === id)!;
      const input = { version, ...change };
      must(await changeBaseField(actor, baseId, tableId, id, input), "changed");
    }
  }
}

async function addViews(at: NewBase): Promise<void> {
  const { client, actor, baseId, tables, ids, gone, omitted } = at;
  for (const table of tables) {
    const tableId = ids.get(table.id)!;
    const resolved = await resolveAllBaseOptions(
      actor,
      baseId,
      tableId,
      withIds(table.views, ids),
    );
    for (const [i, view] of table.views.entries()) {
      const { options, ignored } = resolved![i]!;
      if (dependsOn(view.options, gone) || ignored.some(isDeciding)) {
        omitted.push(omittedView(table, view));
        continue;
      }
      const { name, presentation } = view;
      const shown = { name, presentation, options };
      const into = { baseId, tableId };
      const id = await insertSharedBaseView(client, actor, into, shown);
      ids.set(view.id, id);
    }
  }
}

/** Tables of other bases have a place only while something links to them. */
async function arrange(
  { actor, baseId, tables, ids, gone }: NewBase,
  diagram: BasePart["base"]["diagram"],
): Promise<void> {
  const linked = new Set(
    tables.flatMap(({ fields }) =>
      fields.flatMap(({ id, link }) =>
        gone.has(id) ? [] : (link?.tableId ?? []),
      ),
    ),
  );
  const moved = diagram.flatMap(({ node, x, y }) => {
    const id = ids.get(node);
    if (!id && UUID.test(node) && !linked.has(node)) return [];
    return [{ node: id ?? node, x, y }];
  });
  if (moved.length > 0) {
    must(await arrangeBaseDiagram(actor, baseId, { moved }), "arranged");
  }
}

/** Switched off, like those of a project. Tells its id, null when the actor cannot have it. */
async function addRule(
  { actor, baseId }: NewBase,
  { trigger, action }: PartBaseRule,
): Promise<string | null> {
  const input = { trigger, action };
  const made = await createBaseAutomation(actor, baseId, input);
  if (made.status !== "created") return null;
  const { id, version } = made.automation;
  const off = { active: false, version };
  must(await changeBaseAutomation(actor, baseId, id, off), "changed");
  return id;
}
