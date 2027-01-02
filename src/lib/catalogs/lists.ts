import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, runAtEnd } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { managementDenied } from "@/lib/fields/definitions";
import {
  clientHasProjectPermission,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  isMember,
  lockCatalog,
  recordEntries,
  type CatalogEntry,
} from "./index";
import {
  LISTED_CATALOGS,
  normalizeEntryName,
  type Color,
  type ListedCatalog,
  type StatusCategory,
} from "./rules";

/**
 * The lists that the statuses and types of tasks are in, and which of them a project uses. Every member sees those of
 * the workspace, the oldest is the first one and for whatever names none. One that a project has for itself is seen with
 * the project. Managing them needs what the entries need, and a project chooses its lists with project.manage.
 *
 * Projects that the actor does not see can use a list as well. They are treated alike, and nothing here tells of them:
 * what the database returns of them only goes back to app.record_entry_lists.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The table of the lists is also the object type of their changes, and with _id the column of the project. */
export const KINDS = {
  statuses: { kind: "status", lists: "status_list", entries: "task_status" },
  "task-types": { kind: "type", lists: "type_list", entries: "task_type" },
} as const;

export type EntryList = {
  id: string;
  name: string;
  /** The only project that can use it; null for a list of the workspace. */
  projectId: string | null;
  /** The projects that use it, those that the actor sees. */
  projects: string[];
  version: number;
};

const columns = (catalog: ListedCatalog) =>
  `l.id, l.name, l.project_id AS "projectId", l.version,
   ARRAY(SELECT p.id FROM project p WHERE p.${KINDS[catalog].lists}_id = l.id ORDER BY lower(p.name), p.id) AS projects`;

async function selectList(
  client: PoolClient,
  workspaceId: string,
  catalog: ListedCatalog,
  listId: string,
): Promise<EntryList | null> {
  if (!UUID.test(listId)) return null;
  const { rows } = await client.query<EntryList>(
    `SELECT ${columns(catalog)} FROM ${KINDS[catalog].lists} l WHERE l.id = $1 AND l.workspace_id = $2`,
    [listId, workspaceId],
  );
  return rows[0] ?? null;
}

export type ListPage = {
  items: EntryList[];
  /** The last list of this page, null on the last page. */
  next: string | null;
};

/** The first list of the workspace in front, then its others and those of single projects. Null for who is no member. */
export function listEntryLists(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  input: { limit: number; after: string | null },
): Promise<ListPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<EntryList>(
      `WITH ordered AS (
         SELECT l.*, row_number() OVER (ORDER BY l.project_id IS NOT NULL, l.created_at, l.id) AS number
           FROM ${KINDS[catalog].lists} l WHERE l.workspace_id = $1)
       SELECT ${columns(catalog)} FROM ordered l
        WHERE l.number > COALESCE((SELECT a.number FROM ordered a WHERE a.id = $2), 0)
        ORDER BY l.number LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

/** What the database did, also to projects that the actor does not see. */
type Done = { lists: string[]; tasks: string[]; views: string[] };

/** Call it last, see recordChange. */
const recordLists = (
  client: PoolClient,
  workspaceId: string,
  catalog: ListedCatalog,
  { lists, tasks, views }: Done,
): Promise<void> =>
  runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_entry_lists($1, $2, $3::uuid[], $4::uuid[], $5::uuid[])",
      [KINDS[catalog].kind, workspaceId, lists, tasks, views],
    );
  });

const recordList = (
  client: PoolClient,
  workspaceId: string,
  catalog: ListedCatalog,
  { id, projectId, version }: EntryList,
  kind: "upsert" | "delete",
): Promise<void> =>
  recordChange(client, {
    ...{ workspaceId, projectId, kind, version },
    objectType: KINDS[catalog].lists,
    objectId: id,
  });

const selectEntryVersions = async (
  client: PoolClient,
  catalog: ListedCatalog,
  listId: string,
) =>
  (
    await client.query<{ id: string; version: number }>(
      `SELECT id, version FROM ${KINDS[catalog].entries} WHERE list_id = $1 ORDER BY position, id`,
      [listId],
    )
  ).rows;

export type CreateListResult =
  | { status: "created"; list: EntryList }
  | {
      status:
        | AdministrationDenied
        | "invalid_name"
        /** Not a project of the workspace that the actor sees. */
        | "invalid_project"
        /** Not a list of this catalog that the actor sees. */
        | "invalid_source";
    };

/**
 * Adds a list of the workspace, or with projectId one that this project alone has and uses from then on. It begins with
 * the active entries of copyOf. Without that one of the workspace begins with the template, and one of a project with all
 * that the project has so far: then whatever names a status or type there names its copy, and no name changes.
 */
export function createEntryList(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  input: { name: string; projectId?: string; copyOf?: string },
): Promise<CreateListResult> {
  const name = normalizeEntryName(input.name);
  if (!name) return Promise.resolve({ status: "invalid_name" });
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    await lockCatalog(client, workspaceId, catalog);
    const projectId = input.projectId?.toLowerCase() ?? null;
    if (projectId !== null) {
      const found = UUID.test(projectId)
        ? await client.query(
            "SELECT 1 FROM project WHERE id = $1 AND workspace_id = $2",
            [projectId, workspaceId],
          )
        : null;
      if (!found?.rows[0]) return { status: "invalid_project" as const };
    }
    const denied = await managementDenied(
      client,
      actor,
      workspaceId,
      projectId,
    );
    if (denied) return { status: denied };
    if (
      input.copyOf !== undefined &&
      !(await selectList(client, workspaceId, catalog, input.copyOf))
    ) {
      return { status: "invalid_source" as const };
    }
    const { rows } = await client.query<Omit<Done, "lists"> & { id: string }>(
      "SELECT new_list AS id, tasks, views FROM app.add_entry_list($1, $2, $3, $4, $5)",
      [
        ...[KINDS[catalog].kind, workspaceId, projectId, name],
        input.copyOf ?? null,
      ],
    );
    const { id, ...done } = rows[0]!;
    const list = (await selectList(client, workspaceId, catalog, id))!;
    if (projectId === null) {
      const at = { workspaceId, projectId };
      const entries = await selectEntryVersions(client, catalog, id);
      await recordList(client, workspaceId, catalog, list, "upsert");
      await recordEntries(client, at, catalog, entries);
    } else {
      const lists = [id];
      await recordLists(client, workspaceId, catalog, { ...done, lists });
    }
    return { status: "created" as const, list };
  });
}

/** The list to change or delete, locked with its catalog, or why the actor may not do that. */
async function selectManaged(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  listId: string,
  version: number,
): Promise<
  | { status: "ok"; list: EntryList }
  | { status: AdministrationDenied }
  | VersionConflict
> {
  if (!(await isMember(client, workspaceId))) return { status: "not_found" };
  await lockCatalog(client, workspaceId, catalog);
  const list = await selectList(client, workspaceId, catalog, listId);
  const denied = await managementDenied(
    client,
    actor,
    workspaceId,
    list?.projectId ?? null,
  );
  if (denied) return { status: denied };
  if (!list) return { status: "not_found" };
  const { lists } = KINDS[catalog];
  const conflict = await lockVersion(client, lists, list.id, version);
  return conflict ?? { status: "ok", list };
}

export type RenameListResult =
  | { status: "changed"; list: EntryList }
  | { status: AdministrationDenied | "invalid_name" }
  | VersionConflict;

export function renameEntryList(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  listId: string,
  change: { version: number; name: string },
): Promise<RenameListResult> {
  const name = normalizeEntryName(change.name);
  if (!name) return Promise.resolve({ status: "invalid_name" });
  return withActingAccount(actor, async (client) => {
    const at = [client, actor, workspaceId, catalog, listId] as const;
    const found = await selectManaged(...at, change.version);
    if (found.status !== "ok") return found;
    await client.query(
      `UPDATE ${KINDS[catalog].lists} SET name = $2 WHERE id = $1`,
      [found.list.id, name],
    );
    const list = (await selectList(client, workspaceId, catalog, listId))!;
    await recordList(client, workspaceId, catalog, list, "upsert");
    return { status: "changed" as const, list };
  });
}

export type DeleteListResult =
  | {
      status:
        | "deleted"
        | AdministrationDenied
        /** A workspace keeps one of each kind. */
        | "last_list"
        /** The project that has it for itself still uses it. */
        | "in_use";
    }
  | VersionConflict;

/**
 * Deletes a list with its entries. Projects that use one of the workspace keep it as their own, see
 * app.delete_entry_list: one of them the list itself with all ids, each other one a copy. The answer is the same when
 * there are none.
 */
export function deleteEntryList(
  actor: Actor,
  workspaceId: string,
  catalog: ListedCatalog,
  listId: string,
  version: number,
): Promise<DeleteListResult> {
  return withActingAccount(actor, async (client) => {
    const at = [client, actor, workspaceId, catalog, listId] as const;
    const found = await selectManaged(...at, version);
    if (found.status !== "ok") return found;
    const { list } = found;
    if (list.projectId !== null && list.projects.length > 0) {
      return { status: "in_use" as const };
    }
    const { kind, lists } = KINDS[catalog];
    if (list.projectId === null) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM ${lists} WHERE workspace_id = $1 AND project_id IS NULL AND id <> $2 LIMIT 1`,
        [workspaceId, list.id],
      );
      if (rowCount === 0) return { status: "last_list" as const };
    }
    const entries = await selectEntryVersions(client, catalog, list.id);
    const { rows } = await client.query<Done>(
      "SELECT lists, tasks, views FROM app.delete_entry_list($1, $2)",
      [kind, list.id],
    );
    const place = { workspaceId, projectId: list.projectId };
    await recordList(client, workspaceId, catalog, list, "delete");
    await recordEntries(client, place, catalog, entries, "delete");
    // Behind that, so that whoever sees such a project has the entries again.
    await recordLists(client, workspaceId, catalog, rows[0]!);
    return { status: "deleted" as const };
  });
}

/** The list that applies in a project, with what can be chosen from it. */
export type AppliedList = {
  listId: string;
  listName: string;
  /** Whether the project has it for itself. */
  isOwn: boolean;
  entries: Omit<CatalogEntry, "active" | "version" | "listId">[];
};
export type ProjectCatalogs = {
  /** Of the project, needed to give it other lists. */
  version: number;
  statuses: AppliedList;
  taskTypes: AppliedList;
};

/** SQL for the active entries of the list l in their order. */
const activeSql = (catalog: ListedCatalog) =>
  `(SELECT COALESCE(json_agg(json_build_object('id', e.id, 'name', e.name${
    catalog === "statuses"
      ? ", 'category', e.category, 'color', e.color, 'isDefaultDone', e.is_default_done"
      : ""
  }) ORDER BY e.position, e.id), '[]')
      FROM ${KINDS[catalog].entries} e WHERE e.list_id = l.id AND e.active)`;

const appliedSql = (catalog: ListedCatalog) => {
  const { lists } = KINDS[catalog];
  return `(SELECT json_build_object('listId', l.id, 'listName', l.name, 'isOwn', l.project_id IS NOT NULL,
                                    'entries', ${activeSql(catalog)})
             FROM ${lists} l WHERE l.id = p.${lists}_id)`;
};

export const selectProjectCatalogs = async (
  client: PoolClient,
  projectId: string,
): Promise<ProjectCatalogs | null> =>
  (
    await client.query<ProjectCatalogs>(
      `SELECT p.version, ${appliedSql("statuses")} AS statuses,
              ${appliedSql("task-types")} AS "taskTypes"
         FROM project p WHERE p.id = $1`,
      [projectId],
    )
  ).rows[0] ?? null;

/**
 * The statuses and types that can be chosen for a task of the project, null when the actor does not see it. They apply
 * to the tasks that were created there, see src/lib/tasks/lists.ts.
 */
export function getProjectCatalogs(
  actor: Actor,
  projectId: string,
): Promise<ProjectCatalogs | null> {
  if (!UUID.test(projectId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectProjectCatalogs(client, projectId),
  );
}

export type UseListsResult =
  | { status: "changed"; catalogs: ProjectCatalogs }
  | { status: "not_found" | "forbidden" }
  /** Neither a list of the workspace nor one that the project has for itself. */
  | { status: "invalid_list"; catalog: ListedCatalog }
  | VersionConflict;

/**
 * Gives the project other lists. Its tasks, also those in the trash, get the status of the same name and category there,
 * otherwise the first of the category, and the type of the same name or none.
 */
export function setProjectLists(
  actor: Actor,
  projectId: string,
  change: { version: number } & Partial<Record<ListedCatalog, string>>,
): Promise<UseListsResult> {
  if (!UUID.test(projectId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const found = await client.query<{ id: string; workspaceId: string }>(
      `SELECT id, workspace_id AS "workspaceId" FROM project WHERE id = $1`,
      [projectId],
    );
    if (!found.rows[0]) return { status: "not_found" as const };
    const { id, workspaceId } = found.rows[0];
    if (!(await clientHasProjectPermission(client, id, "project.manage"))) {
      return { status: "forbidden" as const };
    }
    for (const catalog of LISTED_CATALOGS) {
      const listId = change[catalog];
      if (listId === undefined) continue;
      await lockCatalog(client, workspaceId, catalog);
      const list = await selectList(client, workspaceId, catalog, listId);
      if (!list || (list.projectId !== null && list.projectId !== id)) {
        return { status: "invalid_list" as const, catalog };
      }
    }
    await client.query("SELECT app.lock_project_lists(ARRAY[$1::uuid])", [id]);
    // Not lockVersion: others may hold a task while they wait for the key of the project.
    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM project WHERE id = $1 FOR NO KEY UPDATE",
      [id],
    );
    const currentVersion = rows[0]!.version;
    if (currentVersion !== change.version) {
      return { status: "version_conflict" as const, currentVersion };
    }
    const switched = await client.query<{ tasks: string[] }>(
      "SELECT app.use_entry_lists($1, $2, $3) AS tasks",
      [id, change.statuses ?? null, change["task-types"] ?? null],
    );
    const catalogs = (await selectProjectCatalogs(client, id))!;
    if (catalogs.version !== currentVersion) {
      await recordChange(client, {
        ...{ workspaceId, projectId: id, objectType: "project" },
        ...{ objectId: id, kind: "upsert", version: catalogs.version },
      });
    }
    await recordLists(client, workspaceId, "statuses", {
      ...{ lists: [], views: [] },
      tasks: switched.rows[0]!.tasks,
    });
    return { status: "changed" as const, catalogs };
  });
}

export type ListEntry = {
  id: string;
  name: string;
  /** Statuses only, like the next ones. */
  category?: StatusCategory;
  color?: Color;
  isDefaultDone?: boolean;
};
export type ListWithEntries = {
  id: string;
  name: string;
  /** The active ones in their order. */
  entries: ListEntry[];
};

/** The lists of the workspace, the first one in front. */
export const selectWorkspaceLists = async (
  client: PoolClient,
  workspaceId: string,
  catalog: ListedCatalog,
): Promise<ListWithEntries[]> =>
  (
    await client.query<ListWithEntries>(
      `SELECT l.id, l.name, ${activeSql(catalog)} AS entries FROM ${KINDS[catalog].lists} l
        WHERE l.workspace_id = $1 AND l.project_id IS NULL ORDER BY l.created_at, l.id`,
      [workspaceId],
    )
  ).rows;

/**
 * Adds a list for the project alone, with entries whose ids are new. The project only uses it once setProjectLists says
 * so. For a caller that holds the catalog, and only with the right to manage the project.
 */
export async function addProjectList(
  client: PoolClient,
  { workspaceId, projectId }: { workspaceId: string; projectId: string },
  catalog: ListedCatalog,
  { id, name, entries }: ListWithEntries,
): Promise<void> {
  const { lists, entries: table } = KINDS[catalog];
  await client.query(
    `INSERT INTO ${lists} (id, workspace_id, project_id, name) VALUES ($1, $2, $3, $4)`,
    [id, workspaceId, projectId, name],
  );
  const isStatus = catalog === "statuses";
  const done =
    entries.find((entry) => entry.isDefaultDone) ??
    entries.find((entry) => entry.category === "done");
  // The audit log tells of the list, not of what it begins with.
  await client.query("SELECT set_config('app.is_consequence', 'on', true)");
  await client.query(
    `INSERT INTO ${table} (workspace_id, list_id, id, name, position${isStatus ? ", category, color, is_default_done" : ""})
     SELECT $1, $2, u.id, u.name, u.n${isStatus ? ", u.category, u.color, u.id IS NOT DISTINCT FROM $7::uuid" : ""}
       FROM unnest($3::uuid[], $4::text[]${isStatus ? ", $5::text[], $6::text[]" : ""})
            WITH ORDINALITY AS u (id, name${isStatus ? ", category, color" : ""}, n)`,
    [
      ...[workspaceId, id],
      ...[entries.map((entry) => entry.id), entries.map((it) => it.name)],
      ...(isStatus
        ? [
            entries.map((entry) => entry.category),
            entries.map((entry) => entry.color),
            done?.id ?? null,
          ]
        : []),
    ],
  );
  await client.query("SELECT set_config('app.is_consequence', '', true)");
  await recordLists(client, workspaceId, catalog, {
    lists: [id],
    tasks: [],
    views: [],
  });
}
