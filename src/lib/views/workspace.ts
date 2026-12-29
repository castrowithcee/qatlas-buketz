import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  taskGrouping,
  taskOrder,
  workspaceViewOptionsSchema,
} from "@/lib/api/endpoints/aufgaben";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkFieldFilter,
  notInScope,
  workspaceFieldGroup,
  workspaceFieldSort,
} from "@/lib/fields";
import { recordWorkspaceViewChange } from "@/lib/sync";
import type { WorkspaceTaskGrouping } from "@/lib/tasks/rules";
import { normalizeViewName, OPTIONS_MAX_LENGTH } from "./rules";

/**
 * Saved views of the tasks of all projects in a workspace. Each is personal: only its account sees,
 * changes and removes it, any other answers like one that does not exist. A token for single
 * projects sees none, because names and options can tell of the others, and one without access to
 * projects neither.
 */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The query parameters of the workspace task list and its counts, as sent there. */
export type TaskViewOptions = Record<string, string>;
export type TaskView = {
  id: string;
  name: string;
  options: TaskViewOptions;
  version: number;
};
type Row = TaskView & {
  position: string;
  /** Null for the views of the task list of the API. */
  presentation: string | null;
};
export type ViewKind = "tasks" | "my_tasks";

/** $1 is the workspace, $2 the acting account. */
export const selectViewsSql = (kind: ViewKind) =>
  `SELECT id, name, options, version, position::text AS position, presentation
     FROM workspace_view
    WHERE workspace_id = $1 AND created_by = $2 AND kind = '${kind}'`;
const SELECT = selectViewsSql("tasks");

const toView = ({ id, name, options, version }: Row): TaskView => ({
  id,
  name,
  options,
  version,
});

export async function reaches(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId)) return false;
  const result = await client.query<{ allowed: boolean }>(
    "SELECT app.is_workspace_member($1) AND app.token_covers_workspace($1, '{project}') AS allowed",
    [workspaceId],
  );
  return result.rows[0]!.allowed;
}

export async function selectView(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  viewId: string,
  kind: ViewKind = "tasks",
): Promise<Row | null> {
  if (!UUID.test(workspaceId) || !UUID.test(viewId)) return null;
  const result = await client.query<Row>(
    `${selectViewsSql(kind)} AND id = $3`,
    [workspaceId, actor.accountId, viewId],
  );
  return result.rows[0] ?? null;
}

export type InvalidViewOptions = { status: "invalid_options"; message: string };

/** The options as they would be judged as query parameters of the list and its counts. */
async function checkOptions(
  client: PoolClient,
  workspaceId: string,
  options: TaskViewOptions,
): Promise<InvalidViewOptions | null> {
  const invalid = (message: string): InvalidViewOptions => ({
    status: "invalid_options",
    message,
  });
  const text = JSON.stringify(options);
  if (
    text.length > OPTIONS_MAX_LENGTH ||
    !Object.values(options).every(
      (value) => !value.includes("\0") && value.isWellFormed(),
    )
  ) {
    return invalid("The options are too long or hold unusable characters.");
  }
  const parsed = workspaceViewOptionsSchema.safeParse(options);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const key =
      issue.code === "unrecognized_keys" ? issue.keys[0] : issue.path[0];
    return invalid(`Unknown or invalid '${String(key).slice(0, 50)}'.`);
  }
  const { customFields, sort, groupBy } = parsed.data;
  const filter = await checkFieldFilter(
    client,
    { workspaceId },
    customFields ?? {},
  );
  if (filter.status === "invalid") return invalid(filter.message);
  // Only whether the field serves as such a key, the SQL is not run.
  const unused = () => "$1";
  const order = taskOrder(sort);
  if (
    typeof order === "object" &&
    !(await workspaceFieldSort(
      client,
      workspaceId,
      order.fieldId,
      "t.id",
      unused,
    ))
  ) {
    return invalid(`'sort': ${notInScope({ workspaceId })}`);
  }
  const group = groupBy && taskGrouping<WorkspaceTaskGrouping>(groupBy);
  if (
    typeof group === "object" &&
    !(await workspaceFieldGroup(
      client,
      workspaceId,
      group.fieldId,
      "t.id",
      unused,
    ))
  ) {
    return invalid("'groupBy': not a field that forms groups.");
  }
  return null;
}

export type TaskViewCursor = { position: string; id: string };
export type TaskViewPage = { items: TaskView[]; next: TaskViewCursor | null };

/** The views of the account in their order; null when it does not reach the workspace. */
export function listTaskViews(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: TaskViewCursor | null },
): Promise<TaskViewPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) return null;
    const result = await client.query<Row>(
      `${SELECT} AND ($3::numeric IS NULL OR (position, id) > ($3::numeric, $4::uuid))
        ORDER BY workspace_view.position, id LIMIT $5`,
      [
        workspaceId,
        actor.accountId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toView),
      next:
        last && result.rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

export function getTaskView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
): Promise<TaskView | null> {
  return withActingAccount(actor, async (client) => {
    const row = await selectView(client, actor, workspaceId, viewId);
    return row && toView(row);
  });
}

/** Serializes whatever changes the order of the views of an account. */
export const lockViewOrder = (
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `workspace_view_order:${workspaceId.toLowerCase()}:${actor.accountId}`,
  ]);

/** Behind all others of its kind. The caller holds lockViewOrder. */
export async function insertView(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  view: {
    id: string;
    kind: ViewKind;
    name: string;
    presentation: string | null;
    options: object;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO workspace_view
       (id, workspace_id, created_by, kind, name, presentation, options, position)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::jsonb,
            COALESCE(max(position), 0) + 1
       FROM workspace_view
      WHERE workspace_id = $2 AND created_by = $3 AND kind = $4`,
    [
      view.id,
      workspaceId,
      actor.accountId,
      view.kind,
      view.name,
      view.presentation,
      JSON.stringify(view.options),
    ],
  );
}

export type CreateTaskViewResult =
  | { status: "created"; view: TaskView }
  | { status: "invalid_name" | "not_found" }
  | InvalidViewOptions;

/** Adds a view behind all others. */
export function createTaskView(
  actor: Actor,
  workspaceId: string,
  input: { name: string; options: TaskViewOptions },
): Promise<CreateTaskViewResult> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const name = normalizeViewName(input.name);
    if (name === null) return { status: "invalid_name" as const };
    const invalid = await checkOptions(client, workspaceId, input.options);
    if (invalid) return invalid;
    await lockViewOrder(client, actor, workspaceId);
    const id = randomUUID();
    await insertView(client, actor, workspaceId, {
      id,
      kind: "tasks",
      name,
      presentation: null,
      options: input.options,
    });
    const row = (await selectView(client, actor, workspaceId, id))!;
    await recordWorkspaceViewChange(client, {
      workspaceId,
      viewId: row.id,
      kind: "upsert",
      version: row.version,
    });
    return { status: "created" as const, view: toView(row) };
  });
}

export type ChangeTaskViewResult =
  | { status: "changed"; view: TaskView }
  /** invalid_after: the view itself or none of the account in this workspace. */
  | { status: "invalid_name" | "invalid_after" | "not_found" }
  | InvalidViewOptions
  | VersionConflict;

/** Renames a view, changes what it keeps or moves it directly behind another one (null: front). */
export function changeTaskView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
  change: {
    version: number;
    name?: string;
    options?: TaskViewOptions;
    after?: string | null;
  },
): Promise<ChangeTaskViewResult> {
  return withActingAccount(actor, async (client) => {
    // Judged before the options, so that a hidden view answers like a missing one.
    if (!(await selectView(client, actor, workspaceId, viewId))) {
      return { status: "not_found" as const };
    }
    const name =
      change.name === undefined ? undefined : normalizeViewName(change.name);
    if (name === null) return { status: "invalid_name" as const };
    if (change.options) {
      const invalid = await checkOptions(client, workspaceId, change.options);
      if (invalid) return invalid;
    }
    await lockViewOrder(client, actor, workspaceId);
    const before = await selectView(client, actor, workspaceId, viewId);
    if (!before) return { status: "not_found" as const };
    const conflict = await lockVersion(
      client,
      "workspace_view",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "workspace_view",
          ownerColumn: "workspace_id",
          ownerId: workspaceId,
          condition: "created_by = app.acting_account() AND kind = 'tasks'",
        },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      `UPDATE workspace_view SET name = $2, options = $3::jsonb, position = $4::numeric
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        JSON.stringify(change.options ?? before.options),
        position,
      ],
    );
    const row = (await selectView(client, actor, workspaceId, viewId))!;
    if (row.version !== before.version) {
      await recordWorkspaceViewChange(client, {
        workspaceId,
        viewId: row.id,
        kind: "upsert",
        version: row.version,
      });
    }
    return { status: "changed" as const, view: toView(row) };
  });
}

export type RemoveTaskViewResult =
  { status: "removed" | "not_found" } | VersionConflict;

export function removeTaskView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
  version: number,
): Promise<RemoveTaskViewResult> {
  return withActingAccount(actor, async (client) => {
    const row = await selectView(client, actor, workspaceId, viewId);
    if (!row) return { status: "not_found" as const };
    const conflict = await lockVersion(
      client,
      "workspace_view",
      row.id,
      version,
    );
    if (conflict) return conflict;
    await client.query("DELETE FROM workspace_view WHERE id = $1", [row.id]);
    await recordWorkspaceViewChange(client, {
      workspaceId,
      viewId: row.id,
      kind: "delete",
      version: row.version,
    });
    return { status: "removed" as const };
  });
}
