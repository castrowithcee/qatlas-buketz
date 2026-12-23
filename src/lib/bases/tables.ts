import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { normalizeBaseDescription, normalizeBaseName } from "./rules";
import { ENTRY_COUNT_SQL, UUID } from "./shared";

/**
 * The tables of a base, in the order its managers gave them. Reading needs project.view in the base,
 * writing project.manage. An archived base keeps its tables as they are.
 */

export type BaseTable = {
  id: string;
  baseId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  entryCount: number;
  version: number;
};
type TableRow = BaseTable & { position: string };

const COLUMNS = `bt.id, bt.base_id AS "baseId", bt.name, bt.description,
       ${ENTRY_COUNT_SQL} AS "entryCount", bt.version, bt.position::text AS position`;
const toTable = ({
  id,
  baseId,
  name,
  description,
  entryCount,
  version,
}: TableRow): BaseTable => ({
  id,
  baseId,
  name,
  description,
  entryCount,
  version,
});

async function selectTable(
  client: PoolClient,
  baseId: string,
  tableId: string,
): Promise<TableRow | null> {
  if (!UUID.test(tableId)) return null;
  const { rows } = await client.query<TableRow>(
    `SELECT ${COLUMNS} FROM base_table bt WHERE bt.base_id = $1 AND bt.id = $2`,
    [baseId, tableId],
  );
  return rows[0] ?? null;
}

/** One table; null when it does not exist in this base for the actor. */
export function getBaseTable(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<BaseTable | null> {
  if (!UUID.test(baseId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const table = await selectTable(client, baseId, tableId);
    return table && toTable(table);
  });
}

export type BaseTableCursor = { position: string; id: string };
export type BaseTablePage = {
  items: BaseTable[];
  /** Where the next page starts; null on the last page. */
  next: BaseTableCursor | null;
};

/** One page of the tables in their order; null when the base does not exist for the actor. */
export function listBaseTables(
  actor: Actor,
  baseId: string,
  input: { limit: number; after: BaseTableCursor | null },
): Promise<BaseTablePage | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, "base", baseId, "project.view"))
    ) {
      return null;
    }
    // One extra row tells whether another page follows.
    const { rows } = await client.query<TableRow>(
      `SELECT ${COLUMNS} FROM base_table bt
        WHERE bt.base_id = $1
          AND ($2::numeric IS NULL OR (bt.position, bt.id) > ($2::numeric, $3::uuid))
        ORDER BY bt.position, bt.id LIMIT $4`,
      [
        baseId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toTable),
      next:
        last && rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

type Refused = { status: "not_found" | "forbidden" | "archived" };

/**
 * Locks the base for a change of its tables, or tells why there is none. The lock orders these
 * changes, because a position is judged by other rows, and keeps the base from being archived
 * meanwhile. Adding rows that refer to the base does not wait for it.
 */
async function lockBase(
  client: PoolClient,
  baseId: string,
): Promise<Refused | { status: "ok"; workspaceId: string }> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  if (!(await may("project.manage"))) return { status: "forbidden" };
  const { rows } = await client.query<{
    workspaceId: string;
    archived: boolean;
  }>(
    `SELECT workspace_id AS "workspaceId", archived_at IS NOT NULL AS archived
       FROM base WHERE id = $1 FOR NO KEY UPDATE`,
    [baseId],
  );
  const { workspaceId, archived } = rows[0]!;
  return archived ? { status: "archived" } : { status: "ok", workspaceId };
}

const positionIn = (
  client: PoolClient,
  baseId: string,
  tableId: string,
  behind: string | null,
) =>
  positionBehind(
    client,
    { table: "base_table", ownerColumn: "base_id", ownerId: baseId },
    tableId,
    behind,
  );

const recordTable = (
  client: PoolClient,
  workspaceId: string,
  { id, baseId, version }: BaseTable,
) =>
  recordChange(client, {
    workspaceId,
    projectId: baseId,
    objectType: "base_table",
    objectId: id,
    kind: "upsert",
    version,
  });

/** Adds a table behind another one, null for the front. The caller holds the lock of the base. */
async function addTable(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  input: { name: string; description: string; behind: string | null },
): Promise<BaseTable> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO base_table (id, workspace_id, base_id, name, description, position)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      workspaceId,
      baseId,
      input.name,
      input.description,
      await positionIn(client, baseId, id, input.behind),
    ],
  );
  const table = toTable((await selectTable(client, baseId, id))!);
  await recordTable(client, workspaceId, table);
  return table;
}

export type CreateBaseTableResult =
  | { status: "created"; table: BaseTable }
  | { status: "invalid_name" | "invalid_description" }
  | Refused;

/** Adds an empty table behind all others. */
export async function createBaseTable(
  actor: Actor,
  baseId: string,
  input: { name: string; description?: string },
): Promise<CreateBaseTableResult> {
  const name = normalizeBaseName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeBaseDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  return withActingAccount<CreateBaseTableResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM base_table WHERE base_id = $1 ORDER BY position DESC, id DESC LIMIT 1",
      [baseId],
    );
    const table = await addTable(client, base.workspaceId, baseId, {
      name,
      description,
      behind: rows[0]?.id ?? null,
    });
    return { status: "created", table };
  });
}

/** Adds a copy of a table directly behind it, under another name and without its entries. */
export async function duplicateBaseTable(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: { name: string },
): Promise<CreateBaseTableResult> {
  const name = normalizeBaseName(input.name);
  if (name === null) return { status: "invalid_name" };
  return withActingAccount<CreateBaseTableResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const original = await selectTable(client, baseId, tableId);
    if (!original) return { status: "not_found" };
    const table = await addTable(client, base.workspaceId, baseId, {
      name,
      description: original.description,
      behind: original.id,
    });
    return { status: "created", table };
  });
}

export type BaseTableChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
  /** The table to stand directly behind, null for the front. */
  after?: string | null;
};

export type ChangeBaseTableResult =
  | { status: "changed"; table: BaseTable }
  /** invalid_after: the table itself or none of this base. */
  | { status: "invalid_name" | "invalid_description" | "invalid_after" }
  | Refused
  | VersionConflict;

/** Renames, describes and moves a table. */
export async function changeBaseTable(
  actor: Actor,
  baseId: string,
  tableId: string,
  change: BaseTableChange,
): Promise<ChangeBaseTableResult> {
  const name =
    change.name === undefined ? undefined : normalizeBaseName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeBaseDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  return withActingAccount<ChangeBaseTableResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const before = await selectTable(client, baseId, tableId);
    if (!before) return { status: "not_found" };
    const conflict = await lockVersion(
      client,
      "base_table",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionIn(
        client,
        baseId,
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" };
    }
    await client.query(
      `UPDATE base_table SET name = $2, description = $3, position = $4::numeric WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        description ?? before.description,
        position,
      ],
    );
    const table = toTable((await selectTable(client, baseId, before.id))!);
    if (table.version !== before.version) {
      await recordTable(client, base.workspaceId, table);
    }
    return { status: "changed", table };
  });
}
