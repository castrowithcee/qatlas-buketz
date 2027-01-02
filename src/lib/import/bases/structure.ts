import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseField,
  changeBaseFieldOption,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  getBaseField,
  type BaseFieldChange,
  type CreateBaseFieldResult,
  type NewBaseFieldLookup,
  type NumberFormat,
} from "@/lib/bases";
import { lockFormulas } from "@/lib/bases/formula-store";
import { nameOperation } from "@/lib/bases/operation";
import { hasOptions, isComputed, type FieldValue } from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { muteWebhooks } from "@/lib/webhooks";
import { knownSymbol } from "@/lib/symbols/library";
import type { ImportJob } from "../job";
import { loadBaseTargets } from "./assign";
import { mapValue, valueContext, type ValueContext } from "./compare";
import { keyOf, otherSides } from "./format";
import {
  throwWhenClosed,
  enqueueBaseImport,
  selectBaseMapping,
  whileCurrent,
  type ImportBase,
} from "./job";
import {
  newTexts,
  objectKey,
  resolveBaseMapping,
  type BasePlan,
  type FieldPlan,
  type SourceObject,
  type TablePlan,
} from "./mapping";
import { fieldMoves, type ExecutionObject } from "./plan";
import type { BaseMappingKind, BaseStructureGap } from "./rules";

/**
 * Tables, fields and options that an import adds. They come before the entries, but what would hold up
 * an entry only after them: that a field is required, its default, and options that are out of use.
 * Every part notes in its own transaction what it has added, so that nothing is added twice. Without
 * the right to manage the base they stay out, and the entries come as far as their fields are there.
 */

/** Tables, fields and options per transaction, which holds up everybody who writes in the base. */
const PART = 100;
/** Of links, lookups and formulas, which hold up the formulas of the whole workspace. */
const LINKED_PART = 20;
/** Their place in the order of what is added. */
const LINKED = 3;

/** Runs fn like whileCurrent, for a part of the execution that writes to the base. */
export const whileExecuting = <T>(
  job: ImportJob,
  fn: (client: PoolClient, base: ImportBase) => Promise<T>,
): Promise<T | null> =>
  whileCurrent(job, async (client, base) => {
    await muteWebhooks(client);
    await nameOperation(client, "import", job.importId);
    // Two imports from the same source would otherwise add the same at the same time.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`base_import:${base.baseId}:${base.source}`],
    );
    return fn(client, base);
  });

/** Whether the actor may add to the structure and overwrite, asked in every transaction that does. */
export const mayManage = (
  client: PoolClient,
  { baseId }: Pick<ImportBase, "baseId">,
) => clientHasPlacePermission(client, "base", baseId, "project.manage");

/** Keeps where these come from, for the next import to find them again. */
export async function recordOrigins(
  client: PoolClient,
  { workspaceId, baseId, source }: ImportBase,
  objects: readonly (Pick<SourceObject, "table" | "field" | "source"> & {
    kind:
      Exclude<BaseMappingKind, "person"> | "entry" | "file" | "folder" | "view";
    target: string;
  })[],
): Promise<void> {
  if (objects.length === 0) return;
  await client.query(
    `INSERT INTO base_import_origin AS o
            (workspace_id, base_id, source, kind, origin_table, origin_field, origin_id,
             table_id, field_id, option_id, entry_id, file_id, folder_id, view_id)
     SELECT $1::uuid, $2::uuid, $3::text, r.kind, COALESCE(r."table", ''), COALESCE(r.field, ''), r.source,
            CASE r.kind WHEN 'table' THEN r.target END, CASE r.kind WHEN 'field' THEN r.target END,
            CASE r.kind WHEN 'option' THEN r.target END, CASE r.kind WHEN 'entry' THEN r.target END,
            CASE r.kind WHEN 'file' THEN r.target END, CASE r.kind WHEN 'folder' THEN r.target END,
            CASE r.kind WHEN 'view' THEN r.target END
       FROM jsonb_to_recordset($4::jsonb)
         AS r (kind text, "table" text, field text, source text, target uuid)
     ON CONFLICT (base_id, source, kind, origin_table, origin_field, origin_id) DO UPDATE
       SET table_id = excluded.table_id, field_id = excluded.field_id, option_id = excluded.option_id,
           entry_id = excluded.entry_id, file_id = excluded.file_id, folder_id = excluded.folder_id,
           view_id = excluded.view_id, imported_at = now()
     WHERE (o.table_id, o.field_id, o.option_id, o.entry_id, o.file_id, o.folder_id, o.view_id)
           IS DISTINCT FROM (excluded.table_id, excluded.field_id, excluded.option_id, excluded.entry_id,
                             excluded.file_id, excluded.folder_id, excluded.view_id)`,
    [
      workspaceId,
      baseId,
      source,
      JSON.stringify(
        objects.map(({ kind, table, field, source: id, target }) => ({
          kind,
          table,
          field,
          source: id,
          target,
        })),
      ),
    ],
  );
}

/** What is already in the base of these, for recordOrigins. */
export const placed = (objects: readonly ExecutionObject[]) =>
  objects.flatMap(({ kind, table, field, source, target }) =>
    kind === "person" || target === null
      ? []
      : { kind, table, field, source, target },
  );

type Part = {
  client: PoolClient;
  actor: Actor;
  base: ImportBase;
  plan: BasePlan;
  objects: Map<string, ExecutionObject>;
};

/**
 * Does the next part of the work on the structure that some objects still need. True when the job is
 * done with that: it has handed over to the next one, or the import no longer waits for it.
 */
async function work(
  job: ImportJob,
  isOpen: (object: ExecutionObject) => boolean,
  fn: (part: Part, context: ValueContext) => Promise<boolean>,
): Promise<boolean> {
  const { importId, actor } = job;
  const handedOver = await whileExecuting(job, async (client, base) => {
    const stored = (await selectBaseMapping(client, importId))!;
    const objects = stored.decisions as ExecutionObject[];
    if (!objects.some(isOpen)) return false;
    const plan = resolveBaseMapping(
      stored.structure,
      objects,
      await loadBaseTargets(client, actor, stored),
    );
    const part = {
      client,
      actor,
      base,
      plan,
      objects: new Map(objects.map((one) => [objectKey(one), one])),
    };
    if (!(await fn(part, valueContext(plan, stored.structure)))) return false;
    // This raises the version, which ends a second delivery of this job.
    const { rows } = await client.query<{ version: number }>(
      "UPDATE base_import SET objects = $2 WHERE id = $1 RETURNING version",
      [importId, JSON.stringify([...part.objects.values()])],
    );
    await enqueueBaseImport(client, actor, {
      id: importId,
      version: rows[0]!.version,
    });
    return true;
  });
  return handedOver ?? true;
}

const isToAdd = ({ action, state }: ExecutionObject) =>
  action === "new" && !state;

/** Adds the next part of the structure. True when the job ends with that. */
export const addStructure = (job: ImportJob): Promise<boolean> =>
  work(job, isToAdd, async (part) => {
    const { client, base, objects, plan } = part;
    await adopt(client, job.importId, objects);
    const open = () => [...objects.values()].filter(isToAdd);
    const refuse = (object: ExecutionObject) => {
      object.state = "refused";
    };
    if (!(await mayManage(client, base))) {
      open().forEach(refuse);
      return true;
    }
    // An option needs its field, a link both tables, a lookup its link and the field it reads, and a formula
    // all that it names.
    const order = (object: ExecutionObject) => {
      if (object.kind !== "field") return object.kind === "table" ? 0 : 2;
      const field = fieldOf(part, object);
      if (field.type === "link") return LINKED;
      return field.type === "lookup" || field.type === "formula"
        ? LINKED + 1 + plan.calculations.place(field)
        : 1;
    };
    const sorted = open()
      .map((object) => ({ object, order: order(object) }))
      .sort((a, b) => a.order - b.order);
    const linked = sorted.findIndex(({ order }) => order >= LINKED);
    const next = sorted.slice(
      0,
      linked < 0 ? PART : Math.min(PART, linked + LINKED_PART),
    );
    // Before anything here locks the base.
    if (linked >= 0 && linked < next.length) {
      await lockFormulas(client, base.baseId);
    }
    for (const { object } of next) {
      // The other side comes together with a link, and the first field with its table.
      if (isToAdd(object) && !(await ADD[object.kind](part, object))) {
        refuse(object);
      }
    }
    await recordOrigins(
      client,
      base,
      placed([...objects.values()].filter(({ state }) => state === "added")),
    );
    return true;
  });

/** Takes over what another import from the source has added since the preview. */
async function adopt(
  client: PoolClient,
  importId: string,
  objects: ReadonlyMap<string, ExecutionObject>,
): Promise<void> {
  const { rows } = await client.query<SourceObject & { target: string }>(
    `SELECT o.kind, o.origin_table AS "table", o.origin_field AS field, o.origin_id AS source,
            COALESCE(o.table_id, o.field_id, o.option_id) AS target
       FROM base_import i
       JOIN base_import_origin o ON o.base_id = i.base_id AND o.source = i.source
      WHERE i.id = $1 AND o.kind IN ('table', 'field', 'option') AND o.imported_at > i.previewed_at`,
    [importId],
  );
  for (const { target, ...found } of rows) {
    const object = objects.get(objectKey(found));
    if (object && isToAdd(object)) {
      Object.assign(object, {
        action: "existing",
        target,
        type: null,
      } satisfies Partial<ExecutionObject>);
    }
  }
}

const fieldOf = ({ plan }: Pick<Part, "plan">, object: SourceObject) =>
  plan.tables.get(object.table!)!.fields.get(object.field ?? object.source)!;
const objectOf = ({ objects }: Pick<Part, "objects">, of: SourceObject) =>
  objects.get(objectKey(of));
const targetOf = (part: Pick<Part, "objects">, of: SourceObject) =>
  objectOf(part, of)?.target ?? null;
const tableTarget = (part: Pick<Part, "objects">, source: string) =>
  targetOf(part, { kind: "table", table: null, field: null, source });
const fieldTarget = (
  part: Pick<Part, "objects">,
  table: string,
  source: string,
) => targetOf(part, { kind: "field", table, field: null, source });

function added(object: ExecutionObject, id: string): true {
  Object.assign(object, {
    action: "existing",
    target: id,
    type: null,
    state: "added",
  } satisfies Partial<ExecutionObject>);
  return true;
}

/** Whether it was added. What the base refuses stays out, anything about the base itself ends the part. */
function isDone<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
): result is Extract<T, { status: S }> {
  throwWhenClosed(result);
  // Both were asked for in this transaction.
  if (result.status === "not_found" || result.status === "forbidden") {
    throw new Error("The base can no longer be changed");
  }
  return result.status === status;
}

const formatOf = ({ type, source }: FieldPlan): NumberFormat | null =>
  type === "number" ? ((source.format ?? null) as NumberFormat | null) : null;

const ADD: Record<
  BaseMappingKind,
  (part: Part, object: ExecutionObject) => Promise<boolean>
> = {
  // An import adds none.
  person: () => Promise.resolve(false),

  table: async (part, object) => {
    const { client, actor, base, plan } = part;
    const { source, fields, nameField } = plan.tables.get(object.source)!;
    const first = nameField === null ? undefined : fields.get(nameField)!;
    const { name, description } = newTexts(source);
    const result = await createBaseTable(actor, base.baseId, {
      name,
      description,
      ...(first && {
        firstField: {
          ...textsOf(first),
          type: first.type,
          format: formatOf(first),
        },
      }),
    });
    if (!isDone(result, "created")) return false;
    added(object, result.table.id);
    if (first) {
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM base_field WHERE table_id = $1",
        [result.table.id],
      );
      added(objectOf(part, first.entry)!, rows[0]!.id);
    }
    return true;
  },

  field: async (part, object) => {
    const { actor, base, plan } = part;
    const table = object.table!;
    const tableId = tableTarget(part, table);
    if (!tableId) return false;
    const field = fieldOf(part, object);
    const create = (
      more: Pick<
        Parameters<typeof createBaseField>[3],
        "link" | "lookup" | "format" | "formula" | "label"
      >,
    ): Promise<CreateBaseFieldResult> =>
      createBaseField(actor, base.baseId, tableId, {
        ...textsOf(field),
        type: field.type,
        ...more,
      });
    /** Something it needs could not be added, or somebody changed it since the preview. */
    const createText = async () =>
      keep(
        object,
        await createBaseField(actor, base.baseId, tableId, {
          ...newTexts(
            field.source,
            field.type === "formula" ? plan.calculations.show(field) : null,
          ),
          type: "text",
        }),
      );
    switch (field.type) {
      case "link":
        return addLink(part, object, create);
      case "button": {
        const { label } = field.source;
        return (
          keep(object, await create({ label })) ||
          keep(object, await create({}))
        );
      }
      case "formula": {
        const stored = plan.calculations.translate(
          field,
          ({ entry }) => objectOf(part, entry)?.target ?? null,
        );
        const isAdded =
          stored !== null &&
          keep(
            object,
            await create({
              formula: { stored },
              format: plan.calculations.format(field),
            }),
          );
        return isAdded || createText();
      }
      case "lookup": {
        const lookup = lookupOf(part, object);
        const isAdded = lookup && keep(object, await create({ lookup }));
        return isAdded || createText();
      }
      default:
        return keep(object, await create({ format: formatOf(field) }));
    }
  },

  option: async (part, object) => {
    const { actor, base } = part;
    const fieldId = fieldTarget(part, object.table!, object.field!);
    const tableId = tableTarget(part, object.table!);
    if (!fieldId || !tableId) return false;
    const { source } = fieldOf(part, object).options.get(object.source)!;
    const result = await createBaseFieldOption(
      actor,
      base.baseId,
      tableId,
      fieldId,
      {
        name: newTexts(source).name,
        color: source.color ?? "gray",
        icon: knownSymbol(source.icon ?? null),
      },
    );
    if (!isDone(result, "created")) return false;
    return added(object, result.option.id);
  },
};

function textsOf({ source, formula }: FieldPlan) {
  const { name, description } = newTexts(source, formula);
  return { name, description };
}

/** What a lookup reads in the base. Null when it is not there. */
function lookupOf(
  part: Part,
  object: ExecutionObject,
): NewBaseFieldLookup | null {
  const { link, aggregation, field } = fieldOf(part, object).source.lookup!;
  const linkFieldId = fieldTarget(part, object.table!, link);
  if (!linkFieldId || !aggregation) return null;
  if (aggregation === "count") return { linkFieldId, aggregation };
  const through = fieldOf(part, { ...object, source: link });
  const fieldId = fieldTarget(part, through.source.link!.table!, field!);
  return fieldId ? { linkFieldId, aggregation, fieldId } : null;
}

function keep(object: ExecutionObject, result: CreateBaseFieldResult): boolean {
  if (!isDone(result, "created")) return false;
  return added(object, result.field.id);
}

/** Adds a field that links to a table of the source, with the one on the other side if that is new too. */
async function addLink(
  part: Part,
  object: ExecutionObject,
  create: (
    more: Pick<Parameters<typeof createBaseField>[3], "link">,
  ) => Promise<CreateBaseFieldResult>,
): Promise<boolean> {
  const { actor, base, plan } = part;
  const { link } = fieldOf(part, object).source;
  const tableId = tableTarget(part, link!.table!);
  if (!tableId) return false;
  const tables = [...plan.tables.values()].map(({ source }) => source);
  const otherKey = otherSides(tables).get(keyOf(object.table!, object.source));
  const other = [...plan.tables.get(link!.table!)!.fields.values()].find(
    ({ source }) => keyOf(link!.table!, source.id) === otherKey,
  );
  const otherObject = other && objectOf(part, other.entry);
  const isPair =
    other?.type === "link" && otherObject !== undefined && isToAdd(otherObject);
  const result = await create({
    link: {
      kind: "entry",
      multiple: link!.multiple,
      tableId,
      ...(isPair && {
        otherSide: {
          name: textsOf(other).name,
          multiple: other.source.link!.multiple,
        },
      }),
    },
  });
  if (!isDone(result, "created")) return false;
  added(object, result.field.id);
  if (isPair) {
    const id = result.field.link!.target!.fieldId!;
    added(otherObject, id);
    const { description } = textsOf(other);
    if (description !== "") {
      const described = await changeBaseField(actor, base.baseId, tableId, id, {
        version: 1,
        description,
      });
      if (!isDone(described, "changed")) {
        throw new Error("The other side of a link could not be described");
      }
    }
  }
  return true;
}

/** Settings of the source that an added field or option gets after the entries. */
export type LateSettings = {
  required?: true;
  /** Undefined when there is none, null when it has no counterpart in the base. */
  defaultValue?: FieldValue;
  active?: false;
};

export function lateSettings(
  field: FieldPlan,
  option: string | null,
  context: ValueContext,
): LateSettings {
  const { source, type } = field;
  if (option !== null) {
    return field.options.get(option)!.source.active === false
      ? { active: false }
      : {};
  }
  if (type === "link" || type === "file" || isComputed(type)) return {};
  const settings: LateSettings = {};
  if (source.required) settings.required = true;
  if (source.defaultValue != null) {
    const { value } = mapValue(field, source.defaultValue, context);
    const ids = hasOptions(type) ? [value].flat() : [];
    const isKnown = ids.every((id) => typeof id === "string");
    if (value !== null) {
      settings.defaultValue = isKnown ? ((value ?? null) as FieldValue) : null;
    }
  }
  return settings;
}

const isUnfinished = ({ state }: ExecutionObject) => state === "added";

/**
 * Gives the next part of the added fields and options what had to wait for the entries, and their
 * order. True when the job ends with that.
 */
export const finishStructure = (job: ImportJob): Promise<boolean> =>
  work(job, isUnfinished, async (part, context) => {
    const { client, base, plan, objects } = part;
    const open = [...objects.values()].filter(isUnfinished);
    if (!(await mayManage(client, base))) {
      for (const object of open) object.state = "done";
      return true;
    }
    const moves = new Map(
      [...plan.tables.values()].flatMap((table) =>
        movesIn(table, objects).map(({ id, after }) => [id, after] as const),
      ),
    );
    const changes = open.flatMap((object) => {
      if (object.kind === "table" || object.kind === "person") return [];
      const field = fieldOf(part, object);
      const settings = lateSettings(
        field,
        object.kind === "option" ? object.source : null,
        context,
      );
      if (settings.defaultValue === null) delete settings.defaultValue;
      const after = moves.get(object.target!);
      return after === undefined && Object.keys(settings).length === 0
        ? []
        : { object, field, settings, after };
    });
    const next = changes.slice(0, PART);
    for (const { object, field, settings, after } of next) {
      const tableId = tableTarget(part, object.table!)!;
      if (object.kind === "field") {
        await finishField(part, tableId, object.target!, {
          ...settings,
          ...(after !== undefined && { after }),
        });
      } else {
        await retire(part, tableId, field.target!.id, object.target!);
      }
      object.state = "done";
    }
    // Everything else needs nothing, so a structure without late settings is not written again.
    return next.length > 0;
  });

function movesIn(
  { source, entry, target, fields }: TablePlan,
  objects: ReadonlyMap<string, ExecutionObject>,
) {
  if (!target || entry.action === "skip") return [];
  return fieldMoves(
    target.fields.map(({ id }) => id),
    source.fields.flatMap(({ id }) => {
      const object = objects.get(objectKey(fields.get(id)!.entry));
      return object?.state && object.target ? object.target : [];
    }),
  );
}

async function finishField(
  { actor, base }: Part,
  tableId: string,
  fieldId: string,
  { defaultValue, ...change }: Omit<BaseFieldChange, "version">,
): Promise<void> {
  const set = async (one: Omit<BaseFieldChange, "version">) => {
    const { version } = (await getBaseField(
      actor,
      base.baseId,
      tableId,
      fieldId,
    ))!;
    const result = await changeBaseField(actor, base.baseId, tableId, fieldId, {
      version,
      ...one,
    });
    // A default that can no longer be chosen stays out, which the reconciliation tells.
    isDone(result, "changed");
  };
  if (Object.keys(change).length > 0) await set(change);
  if (defaultValue !== undefined) await set({ defaultValue });
}

async function retire(
  { client, actor, base }: Part,
  tableId: string,
  fieldId: string,
  optionId: string,
): Promise<void> {
  const { rows } = await client.query<{ version: number }>(
    "SELECT version FROM base_field_option WHERE id = $1",
    [optionId],
  );
  isDone(
    await changeBaseFieldOption(
      actor,
      base.baseId,
      tableId,
      fieldId,
      optionId,
      { version: rows[0]!.version, active: false },
    ),
    "changed",
  );
}

/** A table, field or option of the source that is not in the base as it was to be. */
export type StructureGap = SourceObject & {
  /** As the source calls it. */
  name: string;
  reason: BaseStructureGap;
};

/** What the structure lacks, read from the base. Only about what the import was to add. */
export async function selectStructureGaps(
  client: PoolClient,
  objects: readonly ExecutionObject[],
  plan: BasePlan,
  context: ValueContext,
): Promise<StructureGap[]> {
  const added = objects.filter(({ state }) => state);
  const { rows } = await client.query<{
    id: string;
    required: boolean;
    hasDefault: boolean;
  }>(
    `SELECT id, required, default_value IS NOT NULL AS "hasDefault"
       FROM base_field WHERE id = ANY ($1::uuid[])`,
    [
      added.flatMap(({ kind, target }) =>
        kind === "field" ? (target ?? []) : [],
      ),
    ],
  );
  const fields = new Map(rows.map((field) => [field.id, field]));
  const names = new Map(
    plan.entries.map((entry) => [objectKey(entry), entry.name]),
  );
  return added.flatMap(({ kind, table, field, source, target }) => {
    const object = { kind, table, field, source };
    const gap = (reason: BaseStructureGap): StructureGap => ({
      ...object,
      name: names.get(objectKey(object))!,
      reason,
    });
    if (target === null) return gap("missing");
    if (kind !== "field" && kind !== "option") return [];
    const planned = fieldOf({ plan }, object);
    const wanted = lateSettings(
      planned,
      kind === "option" ? source : null,
      context,
    );
    if (kind === "option") {
      const isActive = planned.target?.options.some(
        ({ id, active }) => id === target && active,
      );
      return wanted.active === false && isActive ? gap("still_active") : [];
    }
    const now = fields.get(target);
    return [
      ...(wanted.required && !now?.required ? [gap("not_required")] : []),
      ...(wanted.defaultValue !== undefined && !now?.hasDefault
        ? [gap("no_default")]
        : []),
    ];
  });
}
