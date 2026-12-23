import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import type { VersionConflict } from "@/lib/db/version";
import {
  checkFieldValue,
  hasOptions,
  type BaseFieldType,
  type FieldValue,
} from "@/lib/fields/value";
import { sameValue, type FieldValues } from "@/lib/fields/values";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChanges } from "@/lib/sync";
import { seesTable } from "./fields";
import { MAX_WRITTEN_ENTRIES, normalizeBaseDescription } from "./rules";
import { UUID, type Refused } from "./shared";

/**
 * The entries of a table. Reading needs project.view in the base, writing project.edit. This is the
 * only caller of the functions that write them, app.create_base_entries and
 * app.change_base_entries: they check the right and the form of a value, everything else about it
 * is checked here.
 */

export type BaseEntry = {
  id: string;
  tableId: string;
  /** The value of the first field as text, null when it is empty. */
  name: string | null;
  /** By field id, computed ones included. A field that is not listed is empty. */
  values: FieldValues;
  /** Plain text, empty when there is none. */
  description: string;
  version: number;
};

type EntryRow = Pick<
  BaseEntry,
  "id" | "tableId" | "description" | "version"
> & {
  doc: FieldValues;
  createdAt: Date | string;
  updatedAt: Date | string;
  createdBy: string | null;
  updatedBy: string | null;
};

/** The value of a computed field, undefined for every other type. */
function computedValue(type: BaseFieldType, row: EntryRow) {
  switch (type) {
    case "created_at":
      return new Date(row.createdAt).toISOString();
    case "updated_at":
      return new Date(row.updatedAt).toISOString();
    case "created_by":
      return row.createdBy;
    case "updated_by":
      return row.updatedBy;
  }
}

async function selectEntry(
  client: PoolClient,
  tableId: string,
  entryId: string,
): Promise<BaseEntry | null> {
  if (!UUID.test(entryId)) return null;
  const entries = await client.query<EntryRow>(
    `SELECT e.id, e.table_id AS "tableId", e.description, e.version, e.doc,
            e.created_at AS "createdAt", e.updated_at AS "updatedAt",
            e.created_by AS "createdBy", e.updated_by AS "updatedBy"
       FROM base_entry e WHERE e.table_id = $1 AND e.id = $2`,
    [tableId, entryId],
  );
  const row = entries.rows[0];
  if (!row) return null;
  const fields = await client.query<{ id: string; type: BaseFieldType }>(
    "SELECT id, type FROM base_field WHERE table_id = $1 ORDER BY position, id",
    [tableId],
  );
  const values = { ...row.doc };
  for (const { id, type } of fields.rows) {
    const value = computedValue(type, row) ?? null;
    if (value !== null) values[id] = value;
  }
  const first = fields.rows[0]!;
  let name = values[first.id] ?? null;
  if (name !== null && first.type === "single_select") {
    const option = await client.query<{ name: string }>(
      "SELECT name FROM base_field_option WHERE id = $1",
      [name],
    );
    name = option.rows[0]?.name ?? null;
  }
  return {
    id: row.id,
    tableId: row.tableId,
    name: name === null ? null : String(name),
    values,
    description: row.description,
    version: row.version,
  };
}

/** One entry; null when it does not exist in this table for the actor. */
export function getBaseEntry(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
): Promise<BaseEntry | null> {
  return withActingAccount(actor, async (client) =>
    (await seesTable(client, baseId, tableId))
      ? selectEntry(client, tableId, entryId)
      : null,
  );
}

/** New values by field id, null for an empty one. */
type NewValues = Record<string, unknown>;

export type BaseEntryCreation = {
  id?: undefined;
  /** A field that is not named gets its default, one that is null stays empty. */
  values?: NewValues;
  description?: string;
};
export type BaseEntryChange = {
  id: string;
  /**
   * The version the change is based on. What others changed since then does not matter, as long as
   * it is nothing that this change names.
   */
  version: number;
  /** Fields that are not named stay as they are. */
  values?: NewValues;
  description?: string;
};
type Move = {
  /** The entry to stand directly behind, null for the front. */
  after?: string | null;
};

type EntryRefusal =
  | {
      /** invalid_after: the entry itself or none of this table. */
      status:
        "no_entry" | "named_twice" | "invalid_description" | "invalid_after";
    }
  | { status: "invalid_value"; fieldId: string; message: string }
  | VersionConflict;
type Written = {
  status: "created" | "changed";
  id: string;
  version: number;
};
export type WrittenBaseEntry = Written | EntryRefusal;

type Field = {
  id: string;
  type: BaseFieldType;
  required: boolean;
  defaultValue: FieldValue;
};
/** What the values of a table are checked against, as it is until the end of the transaction. */
type Rules = {
  fields: Map<string, Field>;
  /** The options of each field that can be chosen. */
  optionIds: Map<string, Set<string>>;
  /** Those members of the workspace that the new values name. */
  accountIds: Set<string>;
};

/**
 * Keeps the base open and its fields as they are until the end of the transaction, or tells why
 * nothing can be written.
 */
async function holdTable(
  client: PoolClient,
  baseId: string,
  tableId: string,
): Promise<Refused | { status: "ok"; workspaceId: string }> {
  if (!(await seesTable(client, baseId, tableId))) {
    return { status: "not_found" };
  }
  if (
    !(await clientHasPlacePermission(client, "base", baseId, "project.edit"))
  ) {
    return { status: "forbidden" };
  }
  const { rows } = await client.query<{ workspaceId: string; open: boolean }>(
    `SELECT workspace_id AS "workspaceId", app.hold_base_table(id) AS open
       FROM base_table WHERE id = $1`,
    [tableId],
  );
  const { workspaceId, open } = rows[0]!;
  return open ? { status: "ok", workspaceId } : { status: "archived" };
}

async function loadRules(
  client: PoolClient,
  workspaceId: string,
  tableId: string,
  inputs: { values?: NewValues }[],
): Promise<Rules> {
  const fields = await client.query<Field>(
    `SELECT id, type, required, default_value AS "defaultValue"
       FROM base_field WHERE table_id = $1 ORDER BY position, id`,
    [tableId],
  );
  const options = await client.query<{ fieldId: string; ids: string[] }>(
    `SELECT field_id AS "fieldId", json_agg(id) AS ids FROM base_field_option
      WHERE field_id = ANY ($1::uuid[]) AND active GROUP BY field_id`,
    [fields.rows.filter(({ type }) => hasOptions(type)).map(({ id }) => id)],
  );
  const people = fields.rows.filter(({ type }) => type === "person");
  const peopleIds = new Set(people.map(({ id }) => id));
  const named = new Set<unknown>(people.map((field) => field.defaultValue));
  for (const { values = {} } of inputs) {
    for (const [key, value] of Object.entries(values)) {
      if (peopleIds.has(key.toLowerCase())) named.add(value);
    }
  }
  const accounts = await client.query<{ id: string }>(
    "SELECT user_id AS id FROM workspace_member WHERE workspace_id = $1 AND user_id = ANY ($2::uuid[])",
    [
      workspaceId,
      [...named].filter((id) => typeof id === "string" && UUID.test(id)),
    ],
  );
  return {
    fields: new Map(fields.rows.map((field) => [field.id, field])),
    optionIds: new Map(
      options.rows.map(({ fieldId, ids }) => [fieldId, new Set(ids)]),
    ),
    accountIds: new Set(accounts.rows.map(({ id }) => id)),
  };
}

const NONE: ReadonlySet<string> = new Set();

/** What the current value refers to can stay, even if it can no longer be chosen. */
function withKept(known: ReadonlySet<string>, current: FieldValue) {
  const kept = [current]
    .flat()
    .filter((id) => typeof id === "string")
    .filter((id) => !known.has(id));
  return kept.length === 0 ? known : new Set([...known, ...kept]);
}

const checkValue = (
  rules: Rules,
  { id, type }: Field,
  raw: unknown,
  current: FieldValue,
) =>
  checkFieldValue(type, raw, {
    optionIds: hasOptions(type)
      ? withKept(rules.optionIds.get(id) ?? NONE, current)
      : NONE,
    accountIds: type === "person" ? withKept(rules.accountIds, current) : NONE,
  });

/**
 * Checks the new values of an entry. Without current it is a new one, whose other fields get their
 * defaults as long as these can still be chosen.
 */
function checkValues(
  rules: Rules,
  raw: NewValues,
  current?: FieldValues,
): { status: "ok"; values: FieldValues } | EntryRefusal {
  const invalid = (fieldId: string, message: string): EntryRefusal => ({
    status: "invalid_value",
    fieldId,
    message,
  });
  const values: FieldValues = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = rules.fields.get(key.toLowerCase());
    if (!field) return invalid(key, "Not a field of this table.");
    if (field.id in values) return invalid(key, "The field is named twice.");
    const before = current?.[field.id] ?? null;
    const checked = checkValue(rules, field, value, before);
    if (!checked.ok) return invalid(key, checked.message);
    // One that was empty before the field became required does not hold up the change.
    if (
      checked.value === null &&
      field.required &&
      !(current && before === null)
    ) {
      return invalid(key, "The field is required.");
    }
    values[field.id] = sameValue(checked.value, before)
      ? before
      : checked.value;
  }
  if (current) return { status: "ok", values };
  for (const field of rules.fields.values()) {
    if (field.id in values) continue;
    const preset =
      field.defaultValue === null
        ? null
        : checkValue(rules, field, field.defaultValue, null);
    if (preset?.ok) values[field.id] = preset.value;
    else if (field.required) {
      return invalid(field.id, "The field is required.");
    }
  }
  return { status: "ok", values };
}

/** Whether the entry stands directly behind the other one, null for the front. */
async function standsBehind(
  client: PoolClient,
  tableId: string,
  entryId: string,
  after: string | null,
): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT e.id FROM base_entry e JOIN base_entry moved ON moved.id = $2
      WHERE e.table_id = $1 AND (e.position, e.id) < (moved.position, moved.id)
      ORDER BY e.position DESC, e.id DESC LIMIT 1`,
    [tableId, entryId],
  );
  return (rows[0]?.id ?? null) === after;
}

type Change = {
  index: number;
  id: string;
  version: number;
  values: FieldValues;
  description?: string;
  position?: string;
};

type Recorded = { id: string; version: number };

/**
 * Checks the changes against the entries as they are and writes the valid ones. Returns those that
 * made a difference.
 */
async function changeEntries(
  client: PoolClient,
  tableId: string,
  rules: Rules,
  inputs: { index: number; input: BaseEntryChange & Move }[],
  results: WrittenBaseEntry[],
): Promise<Recorded[]> {
  const found = await client.query<{
    id: string;
    version: number;
    doc: FieldValues;
    conflict: boolean;
  }>(
    `SELECT e.id, e.version, e.doc, app.base_entry_conflicts(e, c.change) AS conflict
       FROM jsonb_array_elements($2::jsonb) c(change)
       JOIN base_entry e ON e.id = (c.change ->> 'id')::uuid AND e.table_id = $1`,
    [
      tableId,
      // Only which things it names, a conflict goes before a wrong value.
      JSON.stringify(
        inputs.map(({ input }) => ({
          id: input.id,
          version: input.version,
          values: Object.fromEntries(
            Object.keys(input.values ?? {})
              .filter((key) => UUID.test(key))
              .map((key) => [key.toLowerCase(), null]),
          ),
          ...(input.description !== undefined && { description: null }),
          ...(input.after !== undefined && { position: null }),
        })),
      ),
    ],
  );
  const entries = new Map(found.rows.map((entry) => [entry.id, entry]));
  const changes: Change[] = [];
  for (const { index, input } of inputs) {
    const entry = entries.get(input.id);
    if (!entry) {
      results[index] = { status: "no_entry" };
      continue;
    }
    if (entry.conflict) {
      results[index] = {
        status: "version_conflict",
        currentVersion: entry.version,
      };
      continue;
    }
    const checked = checkValues(rules, input.values ?? {}, entry.doc);
    if (checked.status !== "ok") {
      results[index] = checked;
      continue;
    }
    let position: string | undefined;
    if (input.after !== undefined) {
      const after = input.after?.toLowerCase() ?? null;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`base_entry_order:${tableId}`],
      );
      if (!(await standsBehind(client, tableId, entry.id, after))) {
        const free = await positionBehind(
          client,
          { table: "base_entry", ownerColumn: "table_id", ownerId: tableId },
          entry.id,
          after,
        );
        if (free === null) {
          results[index] = { status: "invalid_after" };
          continue;
        }
        position = free;
      }
    }
    changes.push({
      index,
      id: entry.id,
      version: input.version,
      values: checked.values,
      description: input.description,
      position,
    });
  }
  if (changes.length === 0) return [];
  const written = await client.query<{
    id: string;
    outcome: "changed" | "same" | "conflict";
    version: number;
  }>(
    `SELECT entry_id AS id, outcome, current_version AS version
       FROM app.change_base_entries($1, $2::jsonb)`,
    [tableId, JSON.stringify(changes)],
  );
  const outcomes = new Map(written.rows.map((entry) => [entry.id, entry]));
  for (const { index, id } of changes) {
    const { outcome, version } = outcomes.get(id)!;
    results[index] =
      outcome === "conflict"
        ? { status: "version_conflict", currentVersion: version }
        : { status: "changed", id, version };
  }
  return written.rows.filter(({ outcome }) => outcome === "changed");
}

type WriteResult = Refused | { status: "written"; results: WrittenBaseEntry[] };

async function writeEntries(
  client: PoolClient,
  baseId: string,
  tableId: string,
  inputs: (BaseEntryCreation | (BaseEntryChange & Move))[],
): Promise<WriteResult> {
  const held = await holdTable(client, baseId, tableId);
  if (held.status !== "ok") return held;
  if (inputs.length === 0) return { status: "written", results: [] };
  const { workspaceId } = held;
  const rules = await loadRules(client, workspaceId, tableId, inputs);
  const results: WrittenBaseEntry[] = [];
  const created: {
    id: string;
    values: FieldValues;
    description: string;
  }[] = [];
  const changes: { index: number; input: BaseEntryChange & Move }[] = [];
  const named = new Set<string>();
  for (const [index, input] of inputs.entries()) {
    const description =
      input.description === undefined
        ? undefined
        : normalizeBaseDescription(input.description);
    if (input.id !== undefined) {
      const id = input.id.toLowerCase();
      if (!UUID.test(id)) results[index] = { status: "no_entry" };
      else if (named.has(id)) results[index] = { status: "named_twice" };
      else if (description === null) {
        results[index] = { status: "invalid_description" };
      } else changes.push({ index, input: { ...input, id, description } });
      named.add(id);
      continue;
    }
    if (description === null) {
      results[index] = { status: "invalid_description" };
      continue;
    }
    const checked = checkValues(rules, input.values ?? {});
    if (checked.status !== "ok") {
      results[index] = checked;
      continue;
    }
    const id = randomUUID();
    created.push({
      id,
      values: checked.values,
      description: description ?? "",
    });
    results[index] = { status: "created", id, version: 1 };
  }
  // The changes first: they lock entries, what is new needs no lock.
  const changed =
    changes.length > 0
      ? await changeEntries(client, tableId, rules, changes, results)
      : [];
  if (created.length > 0) {
    await client.query("SELECT app.create_base_entries($1, $2::jsonb)", [
      tableId,
      JSON.stringify(created),
    ]);
  }
  await recordChanges(
    client,
    {
      workspaceId,
      projectId: baseId,
      objectType: "base_entry",
      kind: "upsert",
    },
    [...changed, ...created.map(({ id }) => ({ id, version: 1 }))],
  );
  return { status: "written", results };
}

/**
 * Creates and changes many entries of one table, at most MAX_WRITTEN_ENTRIES. The valid ones are
 * written, in the results every other one has its reason, at the place of its input.
 */
export function writeBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  inputs: (BaseEntryCreation | BaseEntryChange)[],
): Promise<WriteResult> {
  if (inputs.length > MAX_WRITTEN_ENTRIES) {
    throw new Error("Too many entries for one call");
  }
  return withActingAccount(actor, (client) =>
    writeEntries(client, baseId, tableId, inputs),
  );
}

export type WriteBaseEntryResult =
  { status: Written["status"]; entry: BaseEntry } | Refused | EntryRefusal;

function writeOne(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: BaseEntryCreation | (BaseEntryChange & Move),
): Promise<WriteBaseEntryResult> {
  return withActingAccount<WriteBaseEntryResult>(actor, async (client) => {
    const result = await writeEntries(client, baseId, tableId, [input]);
    if (result.status !== "written") return result;
    const written = result.results[0]!;
    if (!("id" in written)) return written;
    const entry = (await selectEntry(client, tableId, written.id))!;
    return { status: written.status, entry };
  });
}

/** Adds an entry behind all others. */
export const createBaseEntry = (
  actor: Actor,
  baseId: string,
  tableId: string,
  input: Omit<BaseEntryCreation, "id">,
) => writeOne(actor, baseId, tableId, input);

/** Changes values and the description of an entry and moves it. */
export const changeBaseEntry = (
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
  change: Omit<BaseEntryChange, "id"> & Move,
) => writeOne(actor, baseId, tableId, { ...change, id: entryId });
