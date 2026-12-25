import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange, recordChanges } from "@/lib/sync";
import {
  entryActor,
  instant,
  micros,
  restorableDay,
  restorableUntil,
  utcDate,
  utcDayKey,
  type EntryActor,
} from "@/lib/tasks/sql";
import { lockBothBases, namesEntries, selectBaseField } from "./fields";
import { resettleFormulas, type PlannedField } from "./formula-plan";
import {
  DEPENDENT_COLUMNS,
  DEPENDENT_TABLES,
  lockFormulas,
  type DependentField,
} from "./formula-store";
import { lockBase, UUID, type Refused } from "./shared";
import { getTableIn, type BaseTable } from "./tables";

/**
 * The trash for tables, fields, entries and apps of bases. The database hides what is deleted from everybody
 * and everything (see the migration base_papierkorb), only the operations here reach it. Deleting and
 * restoring takes the rights of any other change: project.manage in the base for a table, a field or an
 * app, project.edit for an entry. When the time its workspace keeps the trash is over (app.trash_until), the
 * worker deletes it for good, see purge.ts.
 *
 * Entries are in entry-trash.ts, apps in src/lib/apps/trash.ts.
 *
 * Everything of a deleted thing is kept, so it comes back as it was and in any order. What meanwhile
 * ended or was given to somebody else is named instead of taken back.
 */

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
export async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.base_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type BaseTrashKind = "table" | "field" | "entry" | "app";
export type TrashedBaseObject = {
  kind: BaseTrashKind;
  id: string;
  /** Of an entry its first value as text, empty without one. */
  name: string;
  /** The table that it was deleted in, null for a table itself and for an app. */
  table: { id: string; name: string } | null;
  /** Null without project.history, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** What restoring it is based on. */
  version: number;
};

const SEES =
  "x.base_id IN (SELECT app.places_with_permission('project.history'))";
const forHistory = (value: string) => `CASE WHEN ${SEES} THEN ${value} END`;
/** Of a row "x" that has the columns of a deletion. */
const DELETION_COLUMNS = `${forHistory(instant("x.deleted_at"))} AS "deletedAt",
  ${utcDate("x.deleted_at")} AS "deletedOn",
  ${forHistory(entryActor("x", "deleted_by", "deleted_token_name"))} AS "deletedBy",
  CASE WHEN ${SEES} THEN ${restorableUntil("x.workspace_id", "x.deleted_at")}
       ELSE ${restorableDay("x.workspace_id", "x.deleted_at")} END AS "restorableUntil",
  x.version`;
/** The value of the first field of the base_entry "e" of the base_table "t", null when it is empty. */
export const entryNameSql = (e: string, table: string) =>
  `(SELECT app.base_entry_name(n.id, n.type, ${e}.doc, n.conversion_id, ${e}.converted) #>> '{}' FROM base_field n
     WHERE n.table_id = ${table} ORDER BY n.position, n.id LIMIT 1)`;

const SOURCES: Record<BaseTrashKind, { from: string; columns: string }> = {
  table: { from: "base_table_with_trash x", columns: "x.name, NULL AS table" },
  field: {
    from: "base_field_with_trash x JOIN base_table t ON t.id = x.table_id",
    columns: "x.name, json_build_object('id', t.id, 'name', t.name) AS table",
  },
  entry: {
    from: "base_entry_with_trash x JOIN base_table t ON t.id = x.table_id",
    columns: `COALESCE(${entryNameSql("x", "x.table_id")}, '') AS name,
              json_build_object('id', t.id, 'name', t.name) AS table`,
  },
  // Only for those who manage the base, which the policy sees to.
  app: { from: "base_app x", columns: "x.name, NULL AS table" },
};
const KINDS = Object.keys(SOURCES) as BaseTrashKind[];

/** What of these the actor may find in the trash of the base. */
export async function selectTrashed(
  client: PoolClient,
  baseId: string,
  kind: BaseTrashKind,
  ids: string[],
): Promise<TrashedBaseObject[]> {
  const { from, columns } = SOURCES[kind];
  const { rows } = await withTrash(client, () =>
    client.query<TrashedBaseObject>(
      `SELECT '${kind}' AS kind, x.id, ${columns}, ${DELETION_COLUMNS}
         FROM ${from} WHERE x.base_id = $1 AND x.id = ANY ($2::uuid[]) AND x.deleted_at IS NOT NULL`,
      [baseId, ids],
    ),
  );
  return rows;
}

/**
 * The time of the deletion, kind and id of the last one of a part: in microseconds with
 * project.history in the base, else only its day.
 */
export type BaseTrashCursor = { key: string; kind: BaseTrashKind; id: string };
export type ListBaseTrashResult =
  | { status: "ok"; items: TrashedBaseObject[]; next: BaseTrashCursor | null }
  | { status: "not_found" | "forbidden" };

/**
 * What was deleted in a base and can still be restored, the last deleted first, for who edits in it.
 * What is in a deleted table comes back into the list with that table.
 */
export function listBaseTrash(
  actor: Actor,
  baseId: string,
  input: {
    /** All of them when left out. */
    kinds?: BaseTrashKind[];
    limit: number;
    after: BaseTrashCursor | null;
  },
): Promise<ListBaseTrashResult> {
  return withActingAccount<ListBaseTrashResult>(actor, async (client) => {
    const may = (
      permission: "project.view" | "project.edit" | "project.history",
    ) => clientHasPlacePermission(client, "base", baseId, permission);
    if (!(await may("project.view"))) return { status: "not_found" };
    if (!(await may("project.edit"))) return { status: "forbidden" };
    const key = (await may("project.history"))
      ? micros("x.deleted_at")
      : utcDayKey("x.deleted_at");
    const kinds = input.kinds ?? KINDS;
    if (kinds.length === 0) return { status: "ok", items: [], next: null };
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedBaseObject }>(
        `SELECT a.key, a.json FROM (${kinds
          .map(
            (kind) =>
              `(SELECT ${key} AS key, '${kind}' AS kind, x.id,
                       (SELECT row_to_json(r) FROM (SELECT '${kind}' AS kind, x.id, ${SOURCES[kind].columns},
                                                           ${DELETION_COLUMNS}) r) AS json
                  FROM ${SOURCES[kind].from}
                 WHERE x.base_id = $1 AND x.deleted_at IS NOT NULL
                   AND ($2::bigint IS NULL OR (${key}, '${kind}', x.id) < ($2::bigint, $3::text, $4::uuid))
                 ORDER BY ${key} DESC, x.id DESC LIMIT $5)`,
          )
          .join(" UNION ALL ")}) a
         ORDER BY a.key DESC, a.kind DESC, a.id DESC LIMIT $5`,
        [
          baseId,
          input.after?.key ?? null,
          input.after?.kind ?? null,
          input.after?.id ?? null,
          // One extra row tells whether another page follows.
          input.limit + 1,
        ],
      ),
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      status: "ok",
      items: items.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: String(last.key), kind: last.json.kind, id: last.json.id }
          : null,
    };
  });
}

export type BaseTrashCounts = {
  tables: number;
  fields: number;
  entries: number;
  /** Null for whoever does not manage the base. */
  apps: number | null;
};

/** How many objects listBaseTrash would tell of. Null when the actor may not look into the trash. */
export function countBaseTrash(
  actor: Actor,
  baseId: string,
): Promise<BaseTrashCounts | null> {
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.edit" | "project.manage") =>
      clientHasPlacePermission(client, "base", baseId, permission);
    if (!(await may("project.edit"))) return null;
    const isManager = await may("project.manage");
    const count = (kind: BaseTrashKind) =>
      `(SELECT count(*)::integer FROM ${SOURCES[kind].from} WHERE x.base_id = $1 AND x.deleted_at IS NOT NULL)`;
    const { rows } = await withTrash(client, () =>
      client.query<BaseTrashCounts>(
        `SELECT ${count("table")} AS tables, ${count("field")} AS fields, ${count("entry")} AS entries,
                CASE WHEN $2::boolean THEN ${count("app")} END AS apps`,
        [baseId, isManager],
      ),
    );
    return rows[0]!;
  });
}

/** A field that everybody sees differently because of what was deleted or restored. */
type Settled = { id: string; baseId: string; version: number };
const SETTLED = `settled_id AS id, place_id AS "baseId", now_version AS version`;

export async function recordSettled(
  client: PoolClient,
  workspaceId: string,
  settled: Settled[],
) {
  const byBase = Map.groupBy(settled, ({ baseId }) => baseId);
  for (const [projectId, fields] of byBase) {
    await recordChanges(
      client,
      { workspaceId, projectId, objectType: "base_field", kind: "upsert" },
      fields,
    );
  }
}

export type DeleteBaseTableResult =
  { status: "deleted"; table: TrashedBaseObject } | Refused | VersionConflict;

/**
 * Puts a table with its fields, entries and saved views into the trash. Link fields of other tables that
 * lead to it stay without their links, formulas and lookups that read it are not available. A base may
 * be left without any table.
 */
export function deleteBaseTable(
  actor: Actor,
  baseId: string,
  tableId: string,
  version: number,
): Promise<DeleteBaseTableResult> {
  return withActingAccount<DeleteBaseTableResult>(actor, async (client) => {
    await lockFormulas(client, baseId);
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const before = await getTableIn(client, baseId, tableId);
    if (!before) return { status: "not_found" };
    const conflict = await lockVersion(
      client,
      "base_table",
      before.id,
      version,
    );
    if (conflict) return conflict;
    const { rows: settled } = await client.query<Settled>(
      `SELECT ${SETTLED} FROM app.trash_base_table($1)`,
      [before.id],
    );
    const [table] = await selectTrashed(client, baseId, "table", [before.id]);
    await recordChange(client, {
      workspaceId: base.workspaceId,
      projectId: baseId,
      objectType: "base_table",
      objectId: before.id,
      kind: "delete",
      version: table!.version,
    });
    await recordSettled(client, base.workspaceId, settled);
    return { status: "deleted", table: table! };
  });
}

type OtherSide = {
  id: string;
  version: number;
  baseId: string;
  manages: boolean;
  open: boolean;
  trashed: boolean;
};
export type SideRefusal = {
  /** About the base of the other side of a link, which goes and comes back along with it. */
  status: "other_forbidden" | "other_archived";
};

export async function selectOtherSide(
  client: PoolClient,
  fieldId: string,
): Promise<OtherSide | undefined> {
  const { rows } = await client.query<OtherSide>(
    `SELECT other_id AS id, other_version AS version, place_id AS "baseId", manages, is_open AS open,
            is_trashed AS trashed
       FROM app.base_other_side($1)`,
    [fieldId],
  );
  return rows[0];
}

/** Locks what a change of a field takes that concerns both sides of a link. */
async function lockSides(client: PoolClient, baseId: string, fieldId: string) {
  await lockFormulas(client, baseId);
  const other = UUID.test(fieldId)
    ? await selectOtherSide(client, fieldId)
    : undefined;
  const base = await lockBothBases(
    client,
    baseId.toLowerCase(),
    // Nobody changes a deleted base.
    other && !other.trashed ? other.baseId : null,
  );
  if (base.status !== "ok") return base;
  if (other && !other.manages) return { status: "other_forbidden" as const };
  if (other && !other.open) return { status: "other_archived" as const };
  return { ...base, other };
}

const recordOtherSide = (
  client: PoolClient,
  workspaceId: string,
  { id, baseId, version }: OtherSide,
  kind: "upsert" | "delete",
) =>
  recordChange(client, {
    workspaceId,
    projectId: baseId,
    objectType: "base_field",
    objectId: id,
    kind,
    version,
  });

export type DeleteBaseFieldResult =
  | { status: "deleted"; field: TrashedBaseObject }
  /** The first field names the entries. Another one has to stand in front before it can go. */
  | { status: "name_field" }
  | SideRefusal
  | Refused
  | VersionConflict;

/**
 * Puts a field with its values into the trash, a link field together with the one of its other side.
 * Formulas and lookups that read it stay and are not available. Saved views keep naming it.
 */
export function deleteBaseField(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  version: number,
): Promise<DeleteBaseFieldResult> {
  return withActingAccount<DeleteBaseFieldResult>(actor, async (client) => {
    const locked = await lockSides(client, baseId, fieldId);
    // Without a field here nothing is told of another side.
    const before =
      locked.status !== "not_found" &&
      (await getTableIn(client, baseId, tableId))
        ? await selectBaseField(client, tableId, fieldId)
        : null;
    if (locked.status === "forbidden" || locked.status === "archived") {
      return locked;
    }
    if (!before) return { status: "not_found" };
    if (locked.status !== "ok") return locked;
    const conflict = await lockVersion(
      client,
      "base_field",
      before.id,
      version,
    );
    if (conflict) return conflict;
    if (await namesEntries(client, before)) return { status: "name_field" };
    const { rows: settled } = await client.query<Settled>(
      `SELECT ${SETTLED} FROM app.trash_base_field($1)`,
      [before.id],
    );
    const [field] = await selectTrashed(client, baseId, "field", [before.id]);
    const { workspaceId } = locked;
    await recordChange(client, {
      workspaceId,
      projectId: baseId,
      objectType: "base_field",
      objectId: before.id,
      kind: "delete",
      version: field!.version,
    });
    if (locked.other) {
      const other = (await selectOtherSide(client, before.id))!;
      await recordOtherSide(client, workspaceId, other, "delete");
    }
    await recordSettled(client, workspaceId, settled);
    return { status: "deleted", field: field! };
  });
}

/** Fields that came back but still do not work. */
export type UnavailableFields = {
  /**
   * As far as the actor sees them. missing: something that it reads or leads to is deleted, or gone for
   * good. unfit: what it reads was changed meanwhile, so that it no longer fits. Another formula helps, a
   * lookup has to be made again.
   */
  unavailable: (DependentField & { reason: "missing" | "unfit" })[];
  /** How many more there are. */
  hiddenUnavailable: number;
  /** Links between entries that ended because the other entry was deleted for good. */
  lostLinks: number;
};

/** Writes what formulas result in that work again, and finds those that do not. Call it before recording. */
async function resettle(
  client: PoolClient,
  tableId: string,
  ownIds: string[],
  brought: Settled[],
): Promise<{ settled: Settled[] } & Omit<UnavailableFields, "lostLinks">> {
  const ids = brought.map(({ id }) => id);
  const { rows: fields } = await client.query<{ field: PlannedField }>(
    "SELECT f.field FROM app.settled_base_formula_fields($1, $2::uuid[]) f (field)",
    [tableId, ids],
  );
  const { writes, unfit } = resettleFormulas(
    fields.map(({ field }) => field),
    new Set(ids),
  );
  const settled = new Map(brought.map((field) => [field.id, field]));
  if (writes.length + unfit.length > 0) {
    const { rows } = await client.query<Settled>(
      `SELECT ${SETTLED} FROM app.resettle_base_formulas($1, $2::jsonb, $3::uuid[])`,
      [tableId, JSON.stringify(writes), unfit],
    );
    for (const field of rows) settled.set(field.id, field);
  }
  const { rows: unavailable } = await client.query<
    UnavailableFields["unavailable"][number]
  >(
    `SELECT ${DEPENDENT_COLUMNS}, CASE WHEN f.id = ANY ($1::uuid[]) THEN 'unfit' ELSE 'missing' END AS reason
       FROM ${DEPENDENT_TABLES}
      WHERE f.id = ANY ($1::uuid[]) OR f.id = ANY ($2::uuid[]) AND f.lacks
      ORDER BY lower(b.name), lower(t.name), f.position, f.id`,
    [unfit, ownIds],
  );
  const named = new Set(unavailable.map(({ id }) => id));
  return {
    settled: [...settled.values()],
    unavailable,
    hiddenUnavailable: unfit.filter((id) => !named.has(id)).length,
  };
}

/** What a restored table or field had in the trash that it does not have any more afterwards. */
async function selectLost(
  client: PoolClient,
  kind: "table" | "field",
  id: string,
): Promise<{ tableId: string; version: number; lostLinks: number } | null> {
  if (!UUID.test(id)) return null;
  const { rows } = await withTrash(client, () =>
    client.query<{ tableId: string; version: number; lostLinks: number }>(
      `SELECT ${kind === "table" ? "x.id" : "x.table_id"} AS "tableId", x.version, x.lost_links AS "lostLinks"
         FROM base_${kind}_with_trash x WHERE x.id = $1 AND x.deleted_at IS NOT NULL`,
      [id],
    ),
  );
  return rows[0] ?? null;
}

export type RestoreBaseTableResult =
  | ({ status: "restored"; table: BaseTable } & UnavailableFields)
  /** Also for a table that is not in the trash, or no longer. */
  | Refused
  | VersionConflict;

/**
 * Takes a table out of the trash with everything that was in it when it was deleted. What had been deleted in
 * it before stays in the trash.
 */
export function restoreBaseTable(
  actor: Actor,
  baseId: string,
  tableId: string,
  version: number,
): Promise<RestoreBaseTableResult> {
  return withActingAccount<RestoreBaseTableResult>(actor, async (client) => {
    await lockFormulas(client, baseId);
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const { workspaceId } = base;
    const found =
      UUID.test(tableId) &&
      (await selectTrashed(client, baseId, "table", [tableId])).length > 0
        ? await selectLost(client, "table", tableId)
        : null;
    if (!found) return { status: "not_found" };
    if (found.version !== version) {
      return { status: "version_conflict", currentVersion: found.version };
    }
    const { rows: brought } = await client.query<Settled>(
      `SELECT ${SETTLED} FROM app.restore_base_table($1)`,
      [tableId],
    );
    const { rows: own } = await client.query<{ id: string }>(
      "SELECT id FROM base_field WHERE table_id = $1",
      [tableId],
    );
    const { settled, ...rest } = await resettle(
      client,
      tableId,
      own.map(({ id }) => id),
      brought,
    );
    const table = (await getTableIn(client, baseId, tableId))!;
    await recordChange(client, {
      workspaceId,
      projectId: baseId,
      objectType: "base_table",
      objectId: table.id,
      kind: "upsert",
      version: table.version,
    });
    await recordSettled(client, workspaceId, settled);
    const { lostLinks } = found;
    return { status: "restored", table, ...rest, lostLinks };
  });
}

export type RestoreBaseFieldResult =
  | ({
      status: "restored";
      field: { id: string; tableId: string; version: number };
    } & UnavailableFields)
  /** Also for a field that is not in the trash, or no longer, and while its table is there. */
  | SideRefusal
  | Refused
  | VersionConflict;

/** Takes a field out of the trash with its values, a link field together with the one of its other side. */
export function restoreBaseField(
  actor: Actor,
  baseId: string,
  /** Null for one of any table of the base. */
  tableId: string | null,
  fieldId: string,
  version: number,
): Promise<RestoreBaseFieldResult> {
  return withActingAccount<RestoreBaseFieldResult>(actor, async (client) => {
    const locked = await lockSides(client, baseId, fieldId);
    if (
      locked.status === "not_found" ||
      locked.status === "forbidden" ||
      locked.status === "archived"
    ) {
      return locked;
    }
    const found =
      UUID.test(fieldId) &&
      (await selectTrashed(client, baseId, "field", [fieldId])).length > 0
        ? await selectLost(client, "field", fieldId)
        : null;
    // Without a field here nothing is told of another side.
    if (!found || (tableId && found.tableId !== tableId.toLowerCase())) {
      return { status: "not_found" };
    }
    if (locked.status !== "ok") return locked;
    if (found.version !== version) {
      return { status: "version_conflict", currentVersion: found.version };
    }
    const { lostLinks } = found;
    const { rows: brought } = await client.query<Settled>(
      `SELECT ${SETTLED} FROM app.restore_base_field($1)`,
      [fieldId],
    );
    const { settled, ...rest } = await resettle(
      client,
      found.tableId,
      [fieldId, ...(locked.other ? [locked.other.id] : [])],
      brought,
    );
    // Those are among them unless their table is still in the trash.
    await recordSettled(client, locked.workspaceId, settled);
    const id = fieldId.toLowerCase();
    const field = settled.find((one) => one.id === id)!;
    return {
      status: "restored",
      field: { id, tableId: found.tableId, version: field.version },
      ...rest,
      lostLinks,
    };
  });
}
