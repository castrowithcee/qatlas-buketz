import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { FieldType } from "./value";
import type { FieldValues } from "./values";

/**
 * Required fields of tasks. A field is required as soon as one project of the task requires it,
 * whether the actor sees that project or not.
 */

type Client = Pick<PoolClient, "query">;

export type RequiredField = {
  id: string;
  name: string;
  type: FieldType;
  /** Null for a type without options. */
  options: { id: string; name: string; active: boolean }[] | null;
  /** The projects that require it, as far as the actor sees them. */
  projects: { id: string; name: string }[];
  /** Whether a project that the actor does not see requires it. */
  hiddenProject: boolean;
};

/** projectId is null for a project that the actor does not see. */
export type Requirement = { fieldId: string; projectId: string | null };

/**
 * Shows the queries in fn the fields that these tasks need, also one that belongs to a hidden
 * project alone. fn must not pass on the project of a field.
 */
export async function withRequiredFields<T>(
  client: Client,
  taskIds: string[],
  fn: () => Promise<T>,
): Promise<T> {
  const show = (ids: string[]) =>
    client.query("SELECT set_config('buketz.required_fields_of', $1, true)", [
      ids.length > 0 ? `{${ids.join(",")}}` : "",
    ]);
  await show(taskIds);
  const result = await fn();
  await show([]);
  return result;
}

/**
 * What to call the fields of each list of requirements and who requires them, by name. The lists
 * may only name requirements of these tasks or of projects that the actor sees.
 */
export async function describeRequired(
  client: Client,
  taskIds: string[],
  lists: Requirement[][],
): Promise<RequiredField[][]> {
  const all = lists.flat();
  if (all.length === 0) return lists.map(() => []);
  const fields = await withRequiredFields(client, taskIds, () =>
    client.query<Pick<RequiredField, "id" | "name" | "type" | "options">>(
      `SELECT f.id, f.name, f.type,
              CASE WHEN f.type IN ('single_select', 'multi_select')
              THEN (SELECT COALESCE(json_agg(json_build_object(
                             'id', o.id, 'name', o.name, 'active', o.active)
                           ORDER BY o.position, o.id), '[]'::json)
                      FROM field_option o WHERE o.definition_id = f.id) END AS options
         FROM field_definition f
        WHERE f.id = ANY ($1::uuid[])
        ORDER BY lower(f.name), f.id`,
      [[...new Set(all.map(({ fieldId }) => fieldId))]],
    ),
  );
  const projects = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM project WHERE id = ANY ($1::uuid[]) ORDER BY lower(name), id",
    [[...new Set(all.flatMap(({ projectId }) => projectId ?? []))]],
  );
  return lists.map((list) =>
    fields.rows.flatMap((field) => {
      const by = list
        .filter(({ fieldId }) => fieldId === field.id)
        .map(({ projectId }) => projectId);
      if (by.length === 0) return [];
      return {
        ...field,
        projects: projects.rows.filter(({ id }) => by.includes(id)),
        hiddenProject: by.includes(null),
      };
    }),
  );
}

async function requirementsOf(
  client: Client,
  of: { taskId: string } | { projectIds: string[] },
): Promise<Requirement[]> {
  const result =
    "taskId" in of
      ? await client.query<Requirement>(
          `SELECT field_id AS "fieldId", project_id AS "projectId"
             FROM app.required_task_fields(ARRAY[$1::uuid])`,
          [of.taskId],
        )
      : await client.query<Requirement>(
          `SELECT b.definition_id AS "fieldId", b.project_id AS "projectId"
             FROM project_field b JOIN field_definition f ON f.id = b.definition_id
            WHERE b.project_id = ANY ($1::uuid[]) AND b.target = 'task'
              AND b.required AND NOT f.archived`,
          [of.projectIds],
        );
  return result.rows;
}

/**
 * The required fields that these values leave empty: of a task the caller holds the lock of, or of
 * a new one in projects that the actor sees. 0 and false are values.
 */
export async function unmetRequirements(
  client: Client,
  of: { taskId: string } | { projectIds: string[] },
  values: FieldValues,
): Promise<RequiredField[]> {
  const requirements = await requirementsOf(client, of);
  const [unmet] = await describeRequired(
    client,
    "taskId" in of ? [of.taskId] : [],
    [requirements.filter(({ fieldId }) => (values[fieldId] ?? null) === null)],
  );
  return unmet!;
}

/** All fields the projects of a task require, filled or not. Empty when the actor does not see it. */
export function getRequiredFields(
  actor: Actor,
  taskId: string,
): Promise<RequiredField[]> {
  return withActingAccount(actor, (client) =>
    unmetRequirements(client, { taskId }, {}),
  );
}
