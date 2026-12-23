import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import {
  normalizeViewName,
  projectViewOptionsSchema,
  type ProjectViewPresentation,
  type StoredProjectViewOptions,
} from "./rules";
import { reaches, UUID } from "./workspace";

/**
 * Saved views of the project overview of a workspace, without entries in the changes. A personal
 * view exists only for the account that created it, a shared one for every member. Sharing needs
 * projects.create; a shared view is changed by its author and by whoever holds
 * workspace_settings.manage. A view the actor does not see answers like one that does not exist.
 * A token for single projects reaches none.
 *
 * The options are returned as stored; what they name is resolved against what the reader sees.
 */

export type ProjectView = {
  id: string;
  name: string;
  shared: boolean;
  /** Created by the actor. */
  own: boolean;
  /** The actor may rename, change, order and delete it and take back its sharing. */
  canChange: boolean;
  presentation: ProjectViewPresentation;
  options: StoredProjectViewOptions;
  version: number;
};
type Row = ProjectView & { hasAuthor: boolean; position: string };

/** $1 is the workspace, $2 the acting account. */
const SELECT = `SELECT id, name, shared, presentation, options, version,
       position::text AS position,
       created_by IS NOT NULL AS "hasAuthor",
       COALESCE(created_by = $2, false) AS own,
       COALESCE(created_by = $2, false)
         OR (shared AND app.has_workspace_permission($1, 'workspace_settings.manage')) AS "canChange"
  FROM project_list_view WHERE workspace_id = $1`;

const toView = (row: Row): ProjectView => ({
  id: row.id,
  name: row.name,
  shared: row.shared,
  own: row.own,
  canChange: row.canChange,
  presentation: row.presentation,
  options: row.options,
  version: row.version,
});

/** The view in a workspace the actor reaches, else null. */
async function selectView(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  viewId: string,
): Promise<Row | null> {
  if (!UUID.test(viewId) || !(await reaches(client, workspaceId))) return null;
  const result = await client.query<Row>(`${SELECT} AND id = $3`, [
    workspaceId,
    actor.accountId,
    viewId,
  ]);
  return result.rows[0] ?? null;
}

/** Serializes whatever changes the order of the views of a workspace. */
const lockViewOrder = (client: PoolClient, workspaceId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `project_list_view_order:${workspaceId.toLowerCase()}`,
  ]);

/** The views the actor sees, in their order; null when it does not reach the workspace. */
export function listProjectViews(
  actor: Actor,
  workspaceId: string,
): Promise<{ items: ProjectView[]; canShare: boolean } | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) return null;
    const result = await client.query<Row>(
      `${SELECT} ORDER BY project_list_view.position, id`,
      [workspaceId, actor.accountId],
    );
    return {
      items: result.rows.map(toView),
      canShare: await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      ),
    };
  });
}

type Invalid = { status: "invalid_name" | "invalid_options" | "not_found" };

/** Adds a personal view behind all others. */
export function createProjectView(
  actor: Actor,
  workspaceId: string,
  input: {
    name: string;
    presentation: ProjectViewPresentation;
    options: unknown;
  },
): Promise<{ status: "created"; view: ProjectView } | Invalid> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const name = normalizeViewName(input.name);
    if (name === null) return { status: "invalid_name" as const };
    const parsed = projectViewOptionsSchema.safeParse(input.options);
    if (!parsed.success) return { status: "invalid_options" as const };
    await lockViewOrder(client, workspaceId);
    const id = randomUUID();
    await client.query(
      `INSERT INTO project_list_view
         (id, workspace_id, created_by, name, presentation, options, position)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::jsonb,
              COALESCE(max(position), 0) + 1
         FROM project_list_view WHERE workspace_id = $2`,
      [
        id,
        workspaceId,
        actor.accountId,
        name,
        input.presentation,
        JSON.stringify(parsed.data),
      ],
    );
    const row = (await selectView(client, actor, workspaceId, id))!;
    return { status: "created" as const, view: toView(row) };
  });
}

export type ChangeProjectViewResult =
  | { status: "changed"; view: ProjectView }
  /** invalid_after: the view itself or none the actor sees in this workspace. */
  | { status: "invalid_after" | "forbidden" }
  /** Taking the sharing back would leave the view to nobody. */
  | { status: "author_gone" }
  | Invalid
  | VersionConflict;

/**
 * Renames a view, changes what it shows, moves it directly behind another one (null: to the front),
 * shares it or takes the sharing back. A foreign view that is no longer shared is personal to its
 * author again, and the actor does not see it any more.
 */
export function changeProjectView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
  change: {
    version: number;
    name?: string;
    presentation?: ProjectViewPresentation;
    options?: unknown;
    after?: string | null;
    shared?: boolean;
  },
): Promise<ChangeProjectViewResult> {
  return withActingAccount(actor, async (client) => {
    // Judged before the input, so that a hidden view answers like a missing one.
    if (!(await selectView(client, actor, workspaceId, viewId))) {
      return { status: "not_found" as const };
    }
    const name =
      change.name === undefined ? undefined : normalizeViewName(change.name);
    if (name === null) return { status: "invalid_name" as const };
    const parsed =
      change.options === undefined
        ? undefined
        : projectViewOptionsSchema.safeParse(change.options);
    if (parsed && !parsed.success) {
      return { status: "invalid_options" as const };
    }
    await lockViewOrder(client, workspaceId);
    const before = await selectView(client, actor, workspaceId, viewId);
    if (!before) return { status: "not_found" as const };
    if (!before.canChange) return { status: "forbidden" as const };
    const share = change.shared === true && !before.shared;
    if (
      share &&
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      ))
    ) {
      return { status: "forbidden" as const };
    }
    const unshare = change.shared === false && before.shared;
    if (unshare && !before.hasAuthor) {
      return { status: "author_gone" as const };
    }
    const conflict = await lockVersion(
      client,
      "project_list_view",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "project_list_view",
          ownerColumn: "workspace_id",
          ownerId: workspaceId,
        },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      `UPDATE project_list_view SET name = $2, presentation = $3, options = $4::jsonb,
              position = $5::numeric, shared = $6
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        change.presentation ?? before.presentation,
        JSON.stringify(parsed ? parsed.data : before.options),
        position,
        before.shared || share,
      ],
    );
    let row = (await selectView(client, actor, workspaceId, viewId))!;
    if (unshare) {
      const result = await client.query<{ version: number }>(
        "SELECT app.unshare_project_list_view($1) AS version",
        [before.id],
      );
      const { version } = result.rows[0]!;
      row = { ...row, shared: false, canChange: row.own, version };
    }
    return { status: "changed" as const, view: toView(row) };
  });
}

export function removeProjectView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
  version: number,
): Promise<
  { status: "removed" | "not_found" | "forbidden" } | VersionConflict
> {
  return withActingAccount(actor, async (client) => {
    const row = await selectView(client, actor, workspaceId, viewId);
    if (!row) return { status: "not_found" as const };
    if (!row.canChange) return { status: "forbidden" as const };
    const conflict = await lockVersion(
      client,
      "project_list_view",
      row.id,
      version,
    );
    if (conflict) return conflict;
    await client.query("DELETE FROM project_list_view WHERE id = $1", [row.id]);
    return { status: "removed" as const };
  });
}
