import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { viewQuery } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import {
  loadViewSource,
  withPeopleOf,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/list-data";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { recordViewChange } from "@/lib/sync";
import { resolveOptions, type IgnoredPart } from "./content";
import {
  normalizeViewName,
  viewOptionsSchema,
  type Presentation,
  type StoredViewOptions,
} from "./rules";

/**
 * Saved views of the tasks of a project. A personal view exists only for the account that created
 * it, a shared one for everybody who sees the project. Creating needs project.view, sharing also
 * project.edit; a shared view is changed by its author and by whoever holds project.manage. A view
 * the actor does not see answers like one that does not exist.
 */

export { resolveOptions, type IgnoredPart };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SavedView = {
  id: string;
  projectId: string;
  name: string;
  shared: boolean;
  /** Created by the actor. */
  own: boolean;
  /** The actor may rename, change, order and delete it and take back its sharing. */
  canChange: boolean;
  presentation: Presentation;
  options: StoredViewOptions;
  version: number;
};
type Row = SavedView & {
  workspaceId: string;
  createdBy: string | null;
  authorExists: boolean;
  position: string;
};

/** $1 is the project, $2 the acting account. */
const SELECT = `SELECT id, project_id AS "projectId", workspace_id AS "workspaceId",
       created_by AS "createdBy", name, shared, presentation, options, version,
       position::text AS position,
       EXISTS (SELECT 1 FROM auth_user u
                WHERE u.id = created_by AND u.deleted_at IS NULL) AS "authorExists",
       COALESCE(created_by = $2, false) AS own,
       COALESCE(created_by = $2, false)
         OR (shared AND app.has_place_permission(project_id, 'project.manage')) AS "canChange"
  FROM saved_view WHERE project_id = $1`;

const toView = (row: Row): SavedView => ({
  id: row.id,
  projectId: row.projectId,
  name: row.name,
  shared: row.shared,
  own: row.own,
  canChange: row.canChange,
  presentation: row.presentation,
  options: row.options,
  version: row.version,
});

async function selectView(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  viewId: string,
): Promise<Row | null> {
  if (!UUID.test(projectId) || !UUID.test(viewId)) return null;
  const result = await client.query<Row>(`${SELECT} AND id = $3`, [
    projectId,
    actor.accountId,
    viewId,
  ]);
  return result.rows[0] ?? null;
}

/** The workspace of a project the actor sees, else null. */
async function visibleWorkspace(
  client: PoolClient,
  projectId: string,
): Promise<string | null> {
  if (!(await clientHasProjectPermission(client, projectId, "project.view"))) {
    return null;
  }
  const result = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM project WHERE id = $1`,
    [projectId],
  );
  return result.rows[0]?.workspaceId ?? null;
}

export type ViewCursor = { position: string; id: string };
export type ViewPage = { items: SavedView[]; next: ViewCursor | null };

/** The views the actor sees, in their order; null when it does not see the project. */
export function listViews(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: ViewCursor | null },
): Promise<ViewPage | null> {
  return withActingAccount(actor, async (client) => {
    if ((await visibleWorkspace(client, projectId)) === null) return null;
    const result = await client.query<Row>(
      `${SELECT} AND ($3::numeric IS NULL OR (position, id) > ($3::numeric, $4::uuid))
        ORDER BY saved_view.position, id LIMIT $5`,
      [
        projectId,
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

export function getView(
  actor: Actor,
  projectId: string,
  viewId: string,
): Promise<SavedView | null> {
  return withActingAccount(actor, async (client) => {
    const row = await selectView(client, actor, projectId, viewId);
    return row && toView(row);
  });
}

/** What the project offers the actor, to judge options with; null when it does not see it. */
async function sourceOf(
  actor: Actor,
  projectId: string,
  { filters }: Pick<StoredViewOptions, "filters">,
) {
  const workspaceId = await withActingAccount(actor, (client) =>
    visibleWorkspace(client, projectId),
  );
  if (workspaceId === null) return null;
  const loaded = await loadViewSource(actor, workspaceId, projectId);
  return loaded && withPeopleOf(actor, loaded.source, [filters]);
}

export type ResolvedView = {
  view: SavedView;
  options: ReturnType<typeof resolveOptions>["options"];
  /** The query of the address that shows the view, with "?" or empty. */
  query: string;
  ignored: IgnoredPart[];
};

/** The view as it opens for the actor: what no longer exists is left out and named. */
export async function resolveView(
  actor: Actor,
  projectId: string,
  viewId: string,
): Promise<ResolvedView | null> {
  const view = await getView(actor, projectId, viewId);
  const source = view && (await sourceOf(actor, projectId, view.options));
  if (!view || !source) return null;
  const { options, ignored } = resolveOptions(view.options, source);
  const query = viewQuery({ ...options, presentation: view.presentation });
  return { view, options, query, ignored };
}

export type InvalidOptions = {
  status: "invalid_options";
  /** The parts the project does not offer, none when the shape is wrong. */
  ignored: IgnoredPart[];
};

/** New content is taken only when the display options of the project understand all of it. */
async function checkOptions(
  actor: Actor,
  projectId: string,
  input: unknown,
): Promise<
  | { status: "ok"; options: StoredViewOptions }
  | InvalidOptions
  | { status: "not_found" }
> {
  const parsed = viewOptionsSchema.safeParse(input);
  const source = await sourceOf(
    actor,
    projectId,
    parsed.success ? parsed.data : { filters: {} },
  );
  // Before the shape: whoever does not see the project learns nothing else.
  if (!source) return { status: "not_found" };
  if (!parsed.success) return { status: "invalid_options", ignored: [] };
  const { options, ignored } = resolveOptions(parsed.data, source);
  return ignored.length > 0
    ? { status: "invalid_options", ignored }
    : { status: "ok", options };
}

/** Serializes whatever changes the order of the views of a project. */
const lockViewOrder = (client: PoolClient, projectId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `saved_view_order:${projectId.toLowerCase()}`,
  ]);

const record = (
  client: PoolClient,
  row: Pick<Row, "id" | "projectId" | "workspaceId" | "createdBy">,
  shared: boolean,
  version: number,
  kind: "upsert" | "delete" = "upsert",
) =>
  recordViewChange(client, {
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    viewId: row.id,
    kind,
    version,
    onlyFor: shared ? null : row.createdBy,
  });

export type CreateViewResult =
  | { status: "created"; view: SavedView }
  | { status: "invalid_name" | "not_found" }
  | InvalidOptions;

/** Adds a personal view behind all others. */
export async function createView(
  actor: Actor,
  projectId: string,
  input: { name: string; presentation: Presentation; options: unknown },
): Promise<CreateViewResult> {
  const checked = await checkOptions(actor, projectId, input.options);
  if (checked.status === "not_found") return checked;
  const name = normalizeViewName(input.name);
  if (name === null) return { status: "invalid_name" };
  if (checked.status !== "ok") return checked;
  return withActingAccount(actor, async (client) => {
    const workspaceId = await visibleWorkspace(client, projectId);
    if (workspaceId === null) return { status: "not_found" as const };
    await lockViewOrder(client, projectId);
    const id = randomUUID();
    await client.query(
      `INSERT INTO saved_view
         (id, workspace_id, project_id, created_by, name, presentation, options, position)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::jsonb,
              COALESCE(max(position), 0) + 1
         FROM saved_view WHERE project_id = $3`,
      [
        id,
        workspaceId,
        projectId,
        actor.accountId,
        name,
        input.presentation,
        JSON.stringify(checked.options),
      ],
    );
    const row = (await selectView(client, actor, projectId, id))!;
    await record(client, row, false, row.version);
    return { status: "created" as const, view: toView(row) };
  });
}

export type ChangeViewResult =
  | { status: "changed"; view: SavedView }
  /** invalid_after: the view itself or none the actor sees in this project. */
  | { status: "invalid_name" | "invalid_after" | "not_found" | "forbidden" }
  /** Taking the sharing back would leave the view to nobody. */
  | { status: "author_gone" }
  | InvalidOptions
  | VersionConflict;

/**
 * Renames a view, changes what it shows, moves it directly behind another one (null: to the front),
 * shares it or takes the sharing back. A foreign view that is no longer shared is personal to its
 * author again, and the actor does not see it any more.
 */
export async function changeView(
  actor: Actor,
  projectId: string,
  viewId: string,
  change: {
    version: number;
    name?: string;
    presentation?: Presentation;
    options?: unknown;
    after?: string | null;
    shared?: boolean;
  },
): Promise<ChangeViewResult> {
  // Judged before the options, so that a hidden view answers like a missing one.
  if (!(await getView(actor, projectId, viewId))) {
    return { status: "not_found" };
  }
  const checked =
    change.options === undefined
      ? undefined
      : await checkOptions(actor, projectId, change.options);
  if (checked && checked.status !== "ok") return checked;
  const name =
    change.name === undefined ? undefined : normalizeViewName(change.name);
  if (name === null) return { status: "invalid_name" };

  return withActingAccount(actor, async (client) => {
    await lockViewOrder(client, projectId);
    const before = await selectView(client, actor, projectId, viewId);
    if (!before) return { status: "not_found" as const };
    if (!before.canChange) return { status: "forbidden" as const };
    const share = change.shared === true && !before.shared;
    if (
      share &&
      !(await clientHasProjectPermission(client, projectId, "project.edit"))
    ) {
      return { status: "forbidden" as const };
    }
    const unshare = change.shared === false && before.shared;
    if (unshare && !before.authorExists) {
      return { status: "author_gone" as const };
    }
    const conflict = await lockVersion(
      client,
      "saved_view",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        { table: "saved_view", ownerColumn: "project_id", ownerId: projectId },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      `UPDATE saved_view SET name = $2, presentation = $3, options = $4::jsonb,
              position = $5::numeric, shared = $6
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        change.presentation ?? before.presentation,
        JSON.stringify(checked ? checked.options : before.options),
        position,
        before.shared || share,
      ],
    );
    let row = (await selectView(client, actor, projectId, viewId))!;
    if (unshare) {
      const result = await client.query<{ version: number }>(
        "SELECT app.unshare_saved_view($1) AS version",
        [before.id],
      );
      const { version } = result.rows[0]!;
      // For everybody else the view is gone, without telling its version.
      await recordViewChange(client, {
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        viewId: row.id,
        kind: "delete",
        version: null,
        onlyFor: null,
      });
      row = { ...row, shared: false, canChange: row.own, version };
      await record(client, row, false, version);
    } else if (row.version !== before.version) {
      await record(client, row, row.shared, row.version);
    }
    return { status: "changed" as const, view: toView(row) };
  });
}

export type RemoveViewResult =
  { status: "removed" | "not_found" | "forbidden" } | VersionConflict;

export function removeView(
  actor: Actor,
  projectId: string,
  viewId: string,
  version: number,
): Promise<RemoveViewResult> {
  return withActingAccount(actor, async (client) => {
    const row = await selectView(client, actor, projectId, viewId);
    if (!row) return { status: "not_found" as const };
    if (!row.canChange) return { status: "forbidden" as const };
    const conflict = await lockVersion(client, "saved_view", row.id, version);
    if (conflict) return conflict;
    await client.query("DELETE FROM saved_view WHERE id = $1", [row.id]);
    await record(client, row, row.shared, row.version, "delete");
    return { status: "removed" as const };
  });
}
