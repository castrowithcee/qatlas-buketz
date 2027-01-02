import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  CATALOGS,
  hasColor,
  normalizeEntryName,
  type Catalog,
  type Color,
  type StatusCategory,
} from "./rules";

export * from "./rules";

/**
 * The catalogs of a workspace: task statuses, task types, labels of tasks and pages, and project statuses.
 * Every member reads them, changing them needs workspace_catalog.manage and a confirmed TOTP. Entries are
 * deactivated, never deleted: an inactive one stays readable where it is used and must not be
 * offered for new objects.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Page types are deprecated, only src/lib/pages/page-types.ts still changes one. */
type StoredCatalog = Catalog | "page-types";

/**
 * Table and own columns per catalog. The table name is also the object type of its changes. With a function for
 * the first list of a workspace its entries are in lists, and order and minimum stock are those of the list.
 */
const DEFINITIONS: Record<
  StoredCatalog,
  { table: string; columns: string; firstList?: string }
> = {
  statuses: {
    table: "task_status",
    columns: ', c.category, c.is_default_done AS "isDefaultDone", c.color',
    firstList: "app.first_status_list",
  },
  "task-types": {
    table: "task_type",
    columns: "",
    firstList: "app.first_type_list",
  },
  labels: { table: "label", columns: ", c.color" },
  "page-types": { table: "page_type", columns: "" },
  "project-statuses": { table: "project_status", columns: ", c.color" },
};

export type CatalogEntry = {
  id: string;
  name: string;
  active: boolean;
  version: number;
  /** Statuses only. */
  category?: StatusCategory;
  /** Statuses only: the one status of its list that the checkbox of a task sets. */
  isDefaultDone?: boolean;
  /** Statuses, labels and project statuses only. */
  color?: Color;
  /** Statuses and task types only, and only from getWorkspaceCatalogs: the list they are in. */
  listId?: string;
};

/** The owner is what the entry is ordered in: its list, or the workspace for a catalog without lists. */
type EntryRow = CatalogEntry & { position: string; ownerId: string };

function toEntry(row: EntryRow): CatalogEntry {
  const entry: CatalogEntry & Partial<EntryRow> = { ...row };
  delete entry.position;
  delete entry.ownerId;
  return entry;
}

const ownerColumn = (catalog: StoredCatalog) =>
  DEFINITIONS[catalog].firstList ? "list_id" : "workspace_id";

const entryColumns = (catalog: StoredCatalog) =>
  `c.id, c.name, c.active, c.version, c.position::text AS position, c.${ownerColumn(catalog)} AS "ownerId"${DEFINITIONS[catalog].columns}`;

async function selectEntries(
  client: PoolClient,
  workspaceId: string,
  catalog: Catalog,
  after: CatalogPageCursor | null,
  limit: number | null,
): Promise<EntryRow[]> {
  const result = await client.query<EntryRow>(
    `SELECT ${entryColumns(catalog)}
       FROM ${DEFINITIONS[catalog].table} c
      WHERE c.workspace_id = $1
        AND ($2::numeric IS NULL OR (c.position, c.id) > ($2::numeric, $3::uuid))
      ORDER BY c.position, c.id
      LIMIT $4`,
    [workspaceId, after?.position ?? null, after?.id ?? null, limit],
  );
  return result.rows;
}

/** Sort key of the last entry of a page. */
export type CatalogPageCursor = { position: string; id: string };

export type CatalogPage = {
  items: CatalogEntry[];
  /** Where the next page starts; null on the last page. */
  next: CatalogPageCursor | null;
};

/**
 * One page of a catalog in its order, inactive entries included. Null when the actor is no member
 * of the workspace or its token does not reach it.
 */
export function listCatalogPage(
  actor: Actor,
  workspaceId: string,
  catalog: Catalog,
  input: { limit: number; after: CatalogPageCursor | null },
): Promise<CatalogPage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]?.allowed) return null;
    // One extra row tells whether another page follows.
    const rows = await selectEntries(
      client,
      workspaceId,
      catalog,
      input.after,
      input.limit + 1,
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toEntry),
      next:
        rows.length > input.limit && last
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

export type WorkspaceCatalogs = {
  workspaceName: string;
  catalogs: Record<Catalog, CatalogEntry[]>;
  /** Null when the actor may change the catalogs. */
  denied: Exclude<AdministrationDenied, "not_found"> | null;
};

/** What the catalog page shows; null when the actor is no member of the workspace. */
export function getWorkspaceCatalogs(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceCatalogs | null> {
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "workspace_catalog.manage",
    );
    if (denied === "not_found") return null;
    const workspace = await client.query<{ name: string }>(
      "SELECT name FROM workspace WHERE id = $1",
      [workspaceId],
    );
    // The workspace may have been deleted since the access check.
    const name = workspace.rows[0]?.name;
    if (name === undefined) return null;
    const catalogs = {} as Record<Catalog, CatalogEntry[]>;
    for (const catalog of CATALOGS) {
      const rows = await selectEntries(
        client,
        workspaceId,
        catalog,
        null,
        null,
      );
      catalogs[catalog] = rows.map((row) => ({
        ...toEntry(row),
        ...(DEFINITIONS[catalog].firstList && { listId: row.ownerId }),
      }));
    }
    return { workspaceName: name, catalogs, denied };
  });
}

/**
 * Serializes changes to one catalog of a workspace: minimum stock and order are judged by rows
 * other than the changed one.
 */
async function lockCatalog(
  client: PoolClient,
  workspaceId: string,
  table: string,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `${table}:${workspaceId}`,
  ]);
}

/** Those of the ids that are active entries of the workspace. */
export async function selectActive(
  client: PoolClient,
  catalog: Catalog,
  workspaceId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM ${DEFINITIONS[catalog].table} WHERE workspace_id = $1 AND active AND id = ANY ($2::uuid[])`,
    [workspaceId, ids.filter((id) => UUID.test(id))],
  );
  return new Set(rows.map(({ id }) => id));
}

/** Whether all of them are. Each is named once. */
export const areActive = async (
  ...[client, catalog, workspaceId, ids]: Parameters<typeof selectActive>
): Promise<boolean> =>
  (await selectActive(client, catalog, workspaceId, ids)).size === ids.length;

async function selectEntry(
  client: PoolClient,
  workspaceId: string,
  catalog: StoredCatalog,
  id: string,
): Promise<EntryRow | null> {
  const result = await client.query<EntryRow>(
    `SELECT ${entryColumns(catalog)}
       FROM ${DEFINITIONS[catalog].table} c
      WHERE c.workspace_id = $1 AND c.id = $2`,
    [workspaceId, id],
  );
  return result.rows[0] ?? null;
}

async function recordEntries(
  client: PoolClient,
  workspaceId: string,
  table: string,
  entries: { id: string; version: number }[],
): Promise<void> {
  for (const { id, version } of entries) {
    await recordChange(client, {
      workspaceId,
      projectId: null,
      objectType: table,
      objectId: id,
      kind: "upsert",
      version,
    });
  }
}

/** What only one catalog knows comes with it; the category of a status never changes. */
export type NewCatalogEntry =
  | {
      catalog: "statuses";
      name: string;
      category: StatusCategory;
      /** Left out, the database picks one for the stage. */
      color?: Color;
    }
  | {
      catalog: "labels";
      name: string;
      color: Color;
      /** Refuses a second label of this name. */
      uniqueName?: boolean;
    }
  | { catalog: "project-statuses"; name: string; color: Color }
  | { catalog: "task-types"; name: string };

export type CreateEntryResult =
  | { status: "created"; entry: CatalogEntry }
  | { status: AdministrationDenied | "invalid_name" }
  /** With uniqueName alone. */
  | { status: "exists"; entry: CatalogEntry };

/** Adds an active entry at the end of its catalog, in the first list of the workspace where there are lists. */
export async function createCatalogEntry(
  actor: Actor,
  workspaceId: string,
  input: NewCatalogEntry,
): Promise<CreateEntryResult> {
  const name = normalizeEntryName(input.name);
  if (!name) return { status: "invalid_name" };
  const { table, firstList } = DEFINITIONS[input.catalog];
  const own: [string, string][] = [];
  if (input.catalog === "statuses") own.push(["category", input.category]);
  if ("color" in input && input.color) own.push(["color", input.color]);
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "workspace_catalog.manage",
    );
    if (denied) return { status: denied };
    await lockCatalog(client, workspaceId, table);
    if ("uniqueName" in input && input.uniqueName) {
      const same = (
        await selectEntries(client, workspaceId, input.catalog, null, null)
      ).find((entry) => entry.name.toLowerCase() === name.toLowerCase());
      if (same) return { status: "exists" as const, entry: toEntry(same) };
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO ${table} (id, workspace_id, name, position${own.map(([column]) => `, ${column}`).join("")})
       SELECT $1::uuid, $2::uuid, $3::text, COALESCE(max(position), 0) + 1${own.map((_, i) => `, $${i + 4}::text`).join("")}
         FROM ${table} WHERE ${ownerColumn(input.catalog)} = ${firstList ? `${firstList}($2)` : "$2"}`,
      [id, workspaceId, name, ...own.map(([, value]) => value)],
    );
    const entry = await selectEntry(client, workspaceId, input.catalog, id);
    await recordEntries(client, workspaceId, table, [entry!]);
    return { status: "created" as const, entry: toEntry(entry!) };
  });
}

export type CatalogEntryChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  active?: boolean;
  /** Moves the entry directly behind this one, null moves it to the front. */
  after?: string | null;
  /** Statuses only: takes the role over from the status that had it. */
  isDefaultDone?: true;
  /** Statuses, labels and project statuses only. */
  color?: Color;
};

export type ChangeEntryResult =
  | { status: "changed"; entry: CatalogEntry }
  | {
      status:
        | AdministrationDenied
        | "invalid_name"
        /** 'after' is the entry itself or not in this catalog. */
        | "invalid_after"
        /** Only an active status of the category done can be the default. */
        | "invalid_default"
        /** The default has to move to another status before. */
        | "default_done"
        /** No other active status of the category open is left in the list. */
        | "last_open";
    }
  | VersionConflict;

/** Renames, moves, (de)activates and so on, all in one step. */
export async function changeCatalogEntry(
  actor: Actor,
  workspaceId: string,
  catalog: StoredCatalog,
  entryId: string,
  change: CatalogEntryChange,
): Promise<ChangeEntryResult> {
  const name =
    change.name === undefined ? undefined : normalizeEntryName(change.name);
  if (name === null) return { status: "invalid_name" };
  if (!UUID.test(entryId)) return { status: "not_found" };
  const { table } = DEFINITIONS[catalog];
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "workspace_catalog.manage",
    );
    if (denied) return { status: denied };
    await lockCatalog(client, workspaceId, table);
    const before = await selectEntry(client, workspaceId, catalog, entryId);
    if (!before) return { status: "not_found" as const };
    const conflict = await lockVersion(client, table, entryId, change.version);
    if (conflict) return conflict;

    const active = change.active ?? before.active;
    if (change.isDefaultDone && (before.category !== "done" || !active)) {
      return { status: "invalid_default" as const };
    }
    if (before.active && !active && catalog === "statuses") {
      // The default is an active status of the category done, so one of those always remains.
      if (before.isDefaultDone) return { status: "default_done" as const };
      if (
        before.category === "open" &&
        !(await hasOtherActiveOpenStatus(client, before.ownerId, entryId))
      ) {
        return { status: "last_open" as const };
      }
    }
    let position = before.position;
    if (change.after !== undefined) {
      const moved = await positionBehind(
        client,
        {
          table,
          ownerColumn: ownerColumn(catalog),
          ownerId: before.ownerId,
        },
        entryId,
        change.after,
      );
      if (moved === null) return { status: "invalid_after" as const };
      position = moved;
    }

    const changed: { id: string; version: number }[] = [];
    const own: [string, unknown][] = [];
    if (change.isDefaultDone && !before.isDefaultDone) {
      changed.push(
        ...(await clearDefaultDone(client, workspaceId, before.ownerId)),
      );
      own.push(["is_default_done", true]);
    }
    if (change.color && catalog !== "page-types" && hasColor(catalog)) {
      own.push(["color", change.color]);
    }
    await client.query(
      `UPDATE ${table} SET name = $2, active = $3, position = $4::numeric
              ${own.map(([column], i) => `, ${column} = $${i + 5}`).join("")}
        WHERE id = $1`,
      [
        entryId,
        name ?? before.name,
        active,
        position,
        ...own.map(([, value]) => value),
      ],
    );
    const entry = await selectEntry(client, workspaceId, catalog, entryId);
    await recordEntries(client, workspaceId, table, [...changed, entry!]);
    return { status: "changed" as const, entry: toEntry(entry!) };
  });
}

async function hasOtherActiveOpenStatus(
  client: PoolClient,
  listId: string,
  statusId: string,
): Promise<boolean> {
  const result = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM task_status
                     WHERE list_id = $1 AND id <> $2
                       AND category = 'open' AND active) AS found`,
    [listId, statusId],
  );
  return result.rows[0]!.found;
}

async function clearDefaultDone(
  client: PoolClient,
  workspaceId: string,
  listId: string,
): Promise<{ id: string; version: number }[]> {
  const current = await client.query<{ id: string }>(
    "SELECT id FROM task_status WHERE list_id = $1 AND is_default_done",
    [listId],
  );
  const ids = current.rows.map(({ id }) => id);
  const cleared: { id: string; version: number }[] = [];
  for (const id of ids) {
    await client.query(
      "UPDATE task_status SET is_default_done = false WHERE id = $1",
      [id],
    );
    cleared.push((await selectEntry(client, workspaceId, "statuses", id))!);
  }
  return cleared;
}
