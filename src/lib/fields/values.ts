import type { PoolClient } from "pg";
import { withRequiredFields } from "./required";
import {
  checkFieldValue,
  hasOptions,
  type CheckedValue,
  type FieldType,
  type FieldValue,
} from "./value";

/**
 * Values of custom fields at tasks, projects and pages. These are building blocks for the operations of
 * the objects that carry the values: they check the permission, lock the object, count its version
 * and record the change. Whoever sees the object sees all of its values.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Client = Pick<PoolClient, "query">;

/** Values by field id. A field that is not listed is empty. */
export type FieldValues = Record<string, FieldValue>;

/** What carries the value; also the name of the column that refers to it. */
export type ValueOwner = {
  column: "task_id" | "project_id" | "page_id";
  id: string;
};

export const VALUE_COLUMN: Record<FieldType, string> = {
  text: "text_value",
  number: "number_value",
  date: "date_value",
  checkbox: "boolean_value",
  single_select: "option_id",
  multi_select: "option_ids",
  person: "account_id",
};

/** SQL for the FieldValues of the object whose id is the given SQL expression. */
export const fieldValuesSql = (column: ValueOwner["column"], id: string) =>
  `(SELECT COALESCE(json_object_agg(v.definition_id, COALESCE(
       ${Object.values(VALUE_COLUMN)
         .map((name) => `to_json(v.${name})`)
         .join(", ")}) ORDER BY v.definition_id), '{}'::json)
      FROM field_value v WHERE v.${column} = ${id})`;

/**
 * Keeps the types of these fields until the end of the transaction. Call it before reading the type
 * that something about to be written is judged by, or convertField can change it in between.
 */
export async function holdFieldTypes(
  client: Client,
  fieldIds: string[],
): Promise<void> {
  const ids = fieldIds.filter((id) => UUID.test(id));
  if (ids.length === 0) return;
  await client.query("SELECT app.hold_field_types($1::uuid[])", [ids]);
}

/**
 * Checks a value for a field against the options and accounts as they are now. For use inside the
 * transaction that writes the value. What the current value refers to can stay, even if it can no
 * longer be chosen.
 */
export async function checkProjectFieldValue(
  client: Client,
  workspaceId: string,
  field: { id: string; type: FieldType },
  raw: unknown,
  current: FieldValue = null,
): Promise<CheckedValue> {
  const kept = [current].flat().filter((id) => typeof id === "string");
  let optionIds: string[] = [];
  let accountIds: string[] = [];
  if (hasOptions(field.type)) {
    const result = await client.query<{ id: string }>(
      "SELECT id FROM field_option WHERE definition_id = $1 AND active",
      [field.id],
    );
    optionIds = [...kept, ...result.rows.map(({ id }) => id)];
  } else if (field.type === "person" && typeof raw === "string") {
    const result = UUID.test(raw)
      ? await client.query<{ id: string }>(
          "SELECT user_id AS id FROM workspace_member WHERE workspace_id = $1 AND user_id = $2 AND NOT app.is_agent_account(user_id)",
          [workspaceId, raw],
        )
      : null;
    accountIds = [...kept, ...(result?.rows.map(({ id }) => id) ?? [])];
  }
  return checkFieldValue(field.type, raw, {
    optionIds: new Set(optionIds),
    accountIds: new Set(accountIds),
  });
}

type BoundField = {
  id: string;
  type: FieldType;
  archived: boolean;
  defaultValue: FieldValue;
};

/** The fields that tasks of these projects, or the project itself, carry. */
async function boundFields(
  client: Client,
  projectIds: string[],
  target: "task" | "project",
): Promise<BoundField[]> {
  const result = await client.query<BoundField>(
    `SELECT f.id, f.type, f.archived, b.default_value AS "defaultValue"
       FROM project_field b JOIN field_definition f ON f.id = b.definition_id
      WHERE b.project_id = ANY ($1::uuid[]) AND b.target = $2
      ORDER BY b.position, b.id`,
    [projectIds, target],
  );
  return result.rows;
}

/**
 * The fields the projects of a task require, also those the actor does not see. Only inside
 * withRequiredFields. Without default values: those are for new tasks.
 */
async function requiredFields(
  client: Client,
  taskId: string,
): Promise<BoundField[]> {
  const result = await client.query<BoundField>(
    `SELECT DISTINCT f.id, f.type, f.archived, NULL AS "defaultValue"
       FROM app.required_task_fields(ARRAY[$1::uuid]) r
       JOIN field_definition f ON f.id = r.field_id`,
    [taskId],
  );
  return result.rows;
}

export type InvalidFieldValue = {
  status: "invalid";
  field: string;
  message: string;
};
/** Values that differ from the current ones, checked. */
export type CheckedFieldValues = {
  field: { id: string; type: FieldType };
  value: FieldValue;
}[];

/** Whether both mean the same. Several options have no order. */
export const sameValue = (a: FieldValue, b: FieldValue) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((id) => b.includes(id))
    : a === b;

type CheckInput = {
  workspaceId: string;
  projectIds: string[];
  target: "task" | "project";
  /** An existing task: then the fields its hidden projects require can be set as well. */
  taskId?: string;
  values: Record<string, unknown> | undefined;
  current: FieldValues;
  applyDefaults?: boolean;
};
type CheckResult =
  InvalidFieldValue | { status: "ok"; changes: CheckedFieldValues };

/**
 * Checks new values for fields bound to the projects, without writing anything. current are the
 * values of the object. With applyDefaults fields that are not named get their default value, as
 * long as it can still be chosen and no other project has another one.
 */
export async function checkFieldValues(
  client: Client,
  input: CheckInput,
): Promise<CheckResult> {
  const { taskId } = input;
  if (Object.keys(input.values ?? {}).length === 0 && !input.applyDefaults) {
    return { status: "ok", changes: [] };
  }
  const preset = input.applyDefaults
    ? await boundFields(client, input.projectIds, input.target)
    : [];
  await holdFieldTypes(client, [
    ...Object.keys(input.values ?? {}),
    ...preset
      .filter(({ defaultValue }) => defaultValue !== null)
      .map(({ id }) => id),
  ]);
  const bound = await boundFields(client, input.projectIds, input.target);
  if (taskId === undefined) return checkAgainst(client, input, bound);
  return withRequiredFields(client, [taskId], async () =>
    checkAgainst(client, input, [
      ...bound,
      ...(await requiredFields(client, taskId)),
    ]),
  );
}

async function checkAgainst(
  client: Client,
  input: CheckInput,
  fields: BoundField[],
): Promise<CheckResult> {
  const result = await checkNamedValues(
    client,
    input,
    fields,
    input.target === "task"
      ? "Not a field of the tasks in a project of this task."
      : "Not a field of this project.",
    ({ archived }) =>
      archived ? "The field is archived, its value cannot change." : null,
  );
  if (result.status !== "ok" || !input.applyDefaults) return result;
  const { changes } = result;
  const named = new Set(
    Object.keys(input.values ?? {}).map((id) => id.toLowerCase()),
  );
  const defaults = fields.filter(
    ({ id, archived, defaultValue }) =>
      !named.has(id) && !archived && defaultValue !== null,
  );
  for (const field of defaults) {
    const all = defaults.filter(({ id }) => id === field.id);
    if (
      all[0] !== field ||
      !all.every((o) => sameValue(o.defaultValue, field.defaultValue))
    ) {
      continue;
    }
    const checked = await checkProjectFieldValue(
      client,
      input.workspaceId,
      field,
      field.defaultValue,
    );
    if (checked.ok) changes.push({ field, value: checked.value });
  }
  return { status: "ok", changes };
}

/**
 * Checks the named values against these fields. `refuse` tells why a field takes no other value than the current one,
 * null when it does.
 */
export async function checkNamedValues<
  F extends { id: string; type: FieldType },
>(
  client: Client,
  input: Pick<CheckInput, "workspaceId" | "values" | "current">,
  fields: F[],
  unknown: string,
  refuse: (field: F, value: FieldValue) => string | null,
): Promise<CheckResult> {
  const values = Object.entries(input.values ?? {});
  const changes: CheckedFieldValues = [];
  const named = new Set<string>();
  for (const [key, raw] of values) {
    const invalid = (message: string): InvalidFieldValue => ({
      status: "invalid",
      field: `customFields.${key}`,
      message,
    });
    const field = fields.find(({ id }) => id === key.toLowerCase());
    if (!field) return invalid(unknown);
    if (named.has(field.id)) return invalid("The field is named twice.");
    named.add(field.id);
    const current = input.current[field.id] ?? null;
    const checked = await checkProjectFieldValue(
      client,
      input.workspaceId,
      field,
      raw,
      current,
    );
    if (!checked.ok) return invalid(checked.message);
    if (sameValue(checked.value, current)) continue;
    const refused = refuse(field, checked.value);
    if (refused) return invalid(refused);
    changes.push({ field, value: checked.value });
  }
  return { status: "ok", changes };
}

/** Writes checked values. The caller holds the lock of the object and counts its version. */
export async function writeFieldValues(
  client: Client,
  workspaceId: string,
  owner: ValueOwner,
  changes: CheckedFieldValues,
): Promise<void> {
  for (const { field, value } of changes) {
    await client.query(
      `DELETE FROM field_value WHERE ${owner.column} = $1 AND definition_id = $2`,
      [owner.id, field.id],
    );
    if (value === null) continue;
    await client.query(
      `INSERT INTO field_value (workspace_id, ${owner.column}, definition_id, type, ${VALUE_COLUMN[field.type]})
       VALUES ($1, $2, $3, $4, $5)`,
      [workspaceId, owner.id, field.id, field.type, value],
    );
  }
}

/** The accounts the values of an object name. */
export async function valueAccounts(
  client: Client,
  owner: ValueOwner,
): Promise<{ id: string; name: string }[]> {
  const result = await client.query<{ id: string; name: string }>(
    `SELECT DISTINCT u.id, u.name FROM field_value v JOIN auth_user u ON u.id = v.account_id
      WHERE v.${owner.column} = $1`,
    [owner.id],
  );
  return result.rows;
}

/** The accounts named by the person fields of the tasks in a project. */
export async function projectTaskAccounts(
  client: Client,
  projectId: string,
): Promise<{ id: string; name: string }[]> {
  // Fields that belong only to another project of a task stay out.
  const result = await client.query<{ id: string; name: string }>(
    `SELECT DISTINCT u.id, u.name
       FROM project_field f
       JOIN field_value v ON v.definition_id = f.definition_id AND v.account_id IS NOT NULL
       JOIN task_project tp ON tp.task_id = v.task_id AND tp.project_id = f.project_id
       JOIN task t ON t.id = tp.task_id
       JOIN auth_user u ON u.id = v.account_id
      WHERE f.project_id = $1 AND f.target = 'task'`,
    [projectId],
  );
  return result.rows;
}

// Filter and order of the tasks of a project or a workspace, or of the projects of a workspace.
// Archived fields and inactive options count too, because existing values refer to them.

/**
 * Whose fields count: those of one project, or of any project in a workspace that the actor sees.
 * With target "project" those of the projects themselves instead of their tasks.
 */
export type FieldScope =
  { projectId: string } | { workspaceId: string; target?: "project" };

/** The fields of the scope, at least those of the given ids. */
async function taskFields(
  client: Client,
  scope: FieldScope,
  fieldIds: string[],
): Promise<BoundField[]> {
  if ("projectId" in scope) {
    return boundFields(client, [scope.projectId], "task");
  }
  const result = await client.query<BoundField>(
    `SELECT f.id, f.type, f.archived, NULL AS "defaultValue"
       FROM field_definition f
      WHERE f.workspace_id = $1 AND f.id = ANY ($2::uuid[])
        AND EXISTS (SELECT 1 FROM project_field b
                     WHERE b.definition_id = f.id AND b.target = $3)`,
    [
      scope.workspaceId,
      fieldIds.filter((id) => UUID.test(id)),
      scope.target ?? "task",
    ],
  );
  return result.rows;
}
const taskField = async (client: Client, scope: FieldScope, fieldId: string) =>
  (await taskFields(client, scope, [fieldId])).find(
    ({ id }) => id === fieldId.toLowerCase(),
  );

/** How to name a field that is not in the scope, the same for a hidden one and one that does not exist. */
export const notInScope = (scope: FieldScope) =>
  "projectId" in scope
    ? "Not a field of the tasks in this project."
    : scope.target === "project"
      ? "Not a field of a project the account sees."
      : "Not a field of the tasks in a project the account sees.";

/** Adds a parameter to the statement and returns its placeholder. */
export type Parameter = (value: unknown) => string;

export type FieldFilter = { field: BoundField; values: FieldValue[] };

/** Checks a filter: field id to the accepted values, null for the empty one. */
export async function checkFieldFilter(
  client: Client,
  scope: FieldScope,
  filter: Record<string, unknown[]>,
): Promise<InvalidFieldValue | { status: "ok"; filters: FieldFilter[] }> {
  const entries = Object.entries(filter);
  if (entries.length === 0) return { status: "ok", filters: [] };
  const fields = await taskFields(client, scope, Object.keys(filter));
  const filters: FieldFilter[] = [];
  for (const [key, raw] of entries) {
    const invalid = (message: string): InvalidFieldValue => ({
      status: "invalid",
      field: "customFields",
      message: `'${key.slice(0, 50)}': ${message}`,
    });
    const field = fields.find(({ id }) => id === key.toLowerCase());
    if (!field) return invalid(notInScope(scope));
    let optionIds: string[] = [];
    if (hasOptions(field.type)) {
      const result = await client.query<{ id: string }>(
        "SELECT id FROM field_option WHERE definition_id = $1",
        [field.id],
      );
      optionIds = result.rows.map(({ id }) => id);
    }
    const values: FieldValue[] = [];
    for (const entry of raw) {
      // A multi_select is filtered by single options. An account that is gone only finds nothing.
      const checked = checkFieldValue(
        field.type === "multi_select" ? "single_select" : field.type,
        entry,
        {
          optionIds: new Set(optionIds),
          accountIds: new Set(
            typeof entry === "string" && UUID.test(entry)
              ? [entry.toLowerCase()]
              : [],
          ),
        },
      );
      if (!checked.ok) return invalid(checked.message);
      values.push(checked.value);
    }
    filters.push({ field, values });
  }
  return { status: "ok", filters };
}

const FILTER_TYPE: Record<FieldType, string> = {
  text: "text",
  number: "double precision",
  date: "date",
  checkbox: "boolean",
  single_select: "uuid",
  multi_select: "uuid",
  person: "uuid",
};

/** The view of field_value for the tasks of a whole workspace. */
const WORKSPACE_VALUES = "visible_task_value";

/** SQL condition for a task, or a project, that has one of the values of the filter. */
export function fieldFilterSql(
  { field, values }: FieldFilter,
  objectId: string,
  parameter: Parameter,
  { wholeWorkspace = false, owner = "task_id" as ValueOwner["column"] } = {},
): string {
  const of = `SELECT 1 FROM ${wholeWorkspace ? WORKSPACE_VALUES : "field_value"} v WHERE v.${owner} = ${objectId} AND v.definition_id = ${parameter(field.id)}::uuid`;
  const filled = values.filter((value) => value !== null);
  const column = `v.${VALUE_COLUMN[field.type]}`;
  const list = `${parameter(filled)}::${FILTER_TYPE[field.type]}[]`;
  const matches =
    field.type === "multi_select"
      ? `${column} && ${list}`
      : `${column} = ANY (${list})`;
  // An object has one row per field at most, so none that differs means a match or no value.
  return values.includes(null)
    ? `NOT EXISTS (${of} AND (${matches}) IS NOT TRUE)`
    : `EXISTS (${of} AND ${matches})`;
}

const GROUP_TYPES: readonly FieldType[] = [
  "single_select",
  "person",
  "checkbox",
];

/**
 * SQL of the value of a task to group by, as jsonb and NULL for an empty one. Null when the project
 * has no such field or its type does not form groups.
 */
export async function fieldGroupSql(
  client: Client,
  projectId: string,
  fieldId: string,
  taskId: string,
  parameter: Parameter,
): Promise<string | null> {
  const field = await taskField(client, { projectId }, fieldId);
  if (!field || !GROUP_TYPES.includes(field.type)) return null;
  return `(SELECT to_jsonb(v.${VALUE_COLUMN[field.type]}) FROM field_value v
      WHERE v.task_id = ${taskId} AND v.definition_id = ${parameter(field.id)}::uuid)`;
}

/** The value of a project to group by. Null when no visible project has such a field. */
export async function projectFieldGroup(
  client: Client,
  workspaceId: string,
  fieldId: string,
  projectId: string,
  parameter: Parameter,
): Promise<string | null> {
  const scope = { workspaceId, target: "project" } as const;
  const field = await taskField(client, scope, fieldId);
  if (!field || !GROUP_TYPES.includes(field.type)) return null;
  return `(SELECT v.${VALUE_COLUMN[field.type]} FROM field_value v
      WHERE v.project_id = ${projectId} AND v.definition_id = ${parameter(field.id)}::uuid)`;
}

/** What a query over all tasks of a workspace joins for a field, a lookup per task takes too long. */
export type FieldJoin = { join: string; key: string };

/** The same for the tasks of a workspace, as the value itself. */
export async function workspaceFieldGroup(
  client: Client,
  workspaceId: string,
  fieldId: string,
  taskId: string,
  parameter: Parameter,
): Promise<FieldJoin | null> {
  const field = await taskField(client, { workspaceId }, fieldId);
  if (!field || !GROUP_TYPES.includes(field.type)) return null;
  return {
    join: `LEFT JOIN ${WORKSPACE_VALUES} field_group ON field_group.task_id = ${taskId}
             AND field_group.definition_id = ${parameter(field.id)}::uuid`,
    key: `field_group.${VALUE_COLUMN[field.type]}`,
  };
}

export type FieldSort = {
  /** SQL of the sort key, NULL for an empty value. */
  key: string;
  type: "bigint" | "double precision" | "numeric" | "text";
};

/** Length of a text sort key. It travels in the cursor. */
export const TEXT_KEY_LENGTH = 100;

/**
 * How tasks are ordered by the value v of a field: options by their order, several by the first of
 * them, accounts by name, texts by their beginning.
 */
const SORT_VALUE: Record<
  FieldType,
  {
    value: string;
    type: FieldSort["type"];
    /** On the options, given as a table or a subselect. */
    join?: (options: string) => string;
  }
> = {
  text: {
    value: `left(lower(v.text_value), ${TEXT_KEY_LENGTH})`,
    type: "text",
  },
  number: { value: "v.number_value", type: "double precision" },
  date: {
    value: "(v.date_value - DATE '1970-01-01')::bigint",
    type: "bigint",
  },
  checkbox: { value: "v.boolean_value::integer::bigint", type: "bigint" },
  single_select: {
    value: "o.position",
    type: "numeric",
    join: (options) => `JOIN ${options} o ON o.id = v.option_id`,
  },
  multi_select: {
    value: "min(o.position)",
    type: "numeric",
    join: (options) => `JOIN ${options} o ON o.id = ANY (v.option_ids)`,
  },
  person: {
    value: `left(lower(u.name), ${TEXT_KEY_LENGTH})`,
    type: "text",
    join: () => "JOIN auth_user u ON u.id = v.account_id",
  },
};

/** The sort value of the one object, as a lookup of its own. */
function lookupSort(
  field: BoundField,
  owner: ValueOwner["column"],
  objectId: string,
  parameter: Parameter,
): FieldSort {
  const { value, type, join } = SORT_VALUE[field.type];
  return {
    key: `(SELECT ${value} FROM field_value v ${join?.("field_option") ?? ""}
       WHERE v.${owner} = ${objectId} AND v.definition_id = ${parameter(field.id)}::uuid)`,
    type,
  };
}

/** The order of the tasks of a project by a field. Null when the project has no such field. */
export async function fieldSort(
  client: Client,
  projectId: string,
  fieldId: string,
  taskId: string,
  parameter: Parameter,
): Promise<FieldSort | null> {
  const field = await taskField(client, { projectId }, fieldId);
  return field ? lookupSort(field, "task_id", taskId, parameter) : null;
}

/** The order of the projects of a workspace by a field of theirs. */
export async function projectFieldSort(
  client: Client,
  workspaceId: string,
  fieldId: string,
  projectId: string,
  parameter: Parameter,
): Promise<FieldSort | null> {
  const scope = { workspaceId, target: "project" } as const;
  const field = await taskField(client, scope, fieldId);
  return field ? lookupSort(field, "project_id", projectId, parameter) : null;
}

/** The same for the tasks of a workspace. */
export async function workspaceFieldSort(
  client: Client,
  workspaceId: string,
  fieldId: string,
  taskId: string,
  parameter: Parameter,
): Promise<(FieldSort & FieldJoin) | null> {
  const field = await taskField(client, { workspaceId }, fieldId);
  if (!field) return null;
  const { value, type, join } = SORT_VALUE[field.type];
  const id = `${parameter(field.id)}::uuid`;
  // OFFSET 0 has the policy judge the few options once instead of at every value.
  const options = `(SELECT id, position FROM field_option WHERE definition_id = ${id} OFFSET 0)`;
  return {
    join: `LEFT JOIN (SELECT v.task_id, ${value} AS key
                        FROM ${WORKSPACE_VALUES} v ${join?.(options) ?? ""}
                       WHERE v.definition_id = ${id}
                       ${field.type === "multi_select" ? "GROUP BY v.task_id" : ""}) field_sort
             ON field_sort.task_id = ${taskId}`,
    key: "field_sort.key",
    type,
  };
}
