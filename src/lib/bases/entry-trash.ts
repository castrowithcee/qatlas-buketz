import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChanges } from "@/lib/sync";
import { shortIdSql } from "@/lib/tasks/short-id";
import { holdTable } from "./entries";
import { calculateWritten } from "./formula-results";
import { MAX_WRITTEN_ENTRIES } from "./rules";
import { changingBase, UUID, type Refused } from "./shared";
import { entryNameSql, selectTrashed, type TrashedBaseObject } from "./trash";

/** Deleting entries and restoring them, see trash.ts. Needs project.edit in the base. */

/** An entry of a call for several, with the version that it is based on. */
export type BaseEntryVersion = { id: string; version: number };
type EntryRefusal =
  /** no_entry also for one that is in the trash already, or no longer. */
  { status: "no_entry" | "named_twice" } | VersionConflict;

/** Sorts out what cannot be an entry before the database is asked. */
function checkNamed(entries: BaseEntryVersion[]) {
  if (entries.length > MAX_WRITTEN_ENTRIES) {
    throw new Error("Too many entries for one call");
  }
  const refused: (EntryRefusal | undefined)[] = [];
  const asked = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    const id = entry.id.toLowerCase();
    if (!UUID.test(id)) refused[index] = { status: "no_entry" };
    else if (asked.has(id)) refused[index] = { status: "named_twice" };
    else asked.set(id, entry.version);
  }
  return {
    refused,
    asked: JSON.stringify(
      Array.from(asked, ([id, version]) => ({ id, version })),
    ),
  };
}

type EntryRow = {
  id: string;
  baseId: string;
  version: number;
  /** Null at the other end of a link. */
  outcome: string | null;
};

/** Calculates and records the entries that have a new version, also at the other ends of links. */
async function recordEntries(
  client: PoolClient,
  workspaceId: string,
  rows: EntryRow[],
  outcome: "deleted" | "restored",
) {
  const record = async (entries: EntryRow[], kind: "upsert" | "delete") => {
    for (const [projectId, some] of Map.groupBy(entries, (e) => e.baseId)) {
      await recordChanges(
        client,
        { workspaceId, projectId, objectType: "base_entry", kind },
        some,
      );
    }
  };
  const own = rows.filter((row) => row.outcome === outcome);
  const others = rows.filter((row) => row.outcome === null);
  const live = outcome === "deleted" ? others : [...own, ...others];
  await calculateWritten(
    client,
    live.map(({ id }) => id),
  );
  if (outcome === "deleted") await record(own, "delete");
  await record(live, "upsert");
}

export type DeletedBaseEntry =
  { status: "deleted"; id: string; version: number } | EntryRefusal;
export type DeleteBaseEntriesResult =
  Refused | { status: "written"; results: DeletedBaseEntry[] };

/**
 * Puts entries of one table into the trash, at most MAX_WRITTEN_ENTRIES. Every one that cannot be deleted
 * has its reason, at the place of its input, and stays. At other entries their links are gone, for now.
 */
export function deleteBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  entries: BaseEntryVersion[],
): Promise<DeleteBaseEntriesResult> {
  return changingBase(actor, (client) =>
    trashEntries(client, baseId, tableId, entries),
  );
}

export async function trashEntries(
  client: PoolClient,
  baseId: string,
  tableId: string,
  entries: BaseEntryVersion[],
): Promise<DeleteBaseEntriesResult> {
  const { refused, asked } = checkNamed(entries);
  const held = await holdTable(client, baseId, tableId);
  if (held.status !== "ok") return held;
  const { rows } = await client.query<EntryRow>(
    `SELECT entry_id AS id, place_id AS "baseId", outcome, current_version AS version
         FROM app.trash_base_entries($1, $2::jsonb)`,
    [tableId, asked],
  );
  await recordEntries(client, held.workspaceId, rows, "deleted");
  const found = new Map(
    rows.filter(({ outcome }) => outcome).map((row) => [row.id, row]),
  );
  return {
    status: "written",
    results: entries.map(({ id }, index): DeletedBaseEntry => {
      if (refused[index]) return refused[index];
      const { outcome, version } = found.get(id.toLowerCase())!;
      if (outcome === "deleted") {
        return { status: "deleted", id: id.toLowerCase(), version };
      }
      return outcome === "conflict"
        ? { status: "version_conflict", currentVersion: version }
        : { status: "no_entry" };
    }),
  };
}

export type DeleteBaseEntryResult =
  { status: "deleted"; entry: TrashedBaseObject } | EntryRefusal | Refused;

/** Puts one entry into the trash. */
export function deleteBaseEntry(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
  version: number,
): Promise<DeleteBaseEntryResult> {
  return changingBase<DeleteBaseEntryResult>(actor, async (client) => {
    const written = await trashEntries(client, baseId, tableId, [
      { id: entryId, version },
    ]);
    if (written.status !== "written") return written;
    const result = written.results[0]!;
    if (result.status !== "deleted") return result;
    const [entry] = await selectTrashed(client, baseId, "entry", [result.id]);
    return { status: "deleted", entry: entry! };
  });
}

/** The version of an entry in the trash, to restore it from. Null when it is not there or the actor may not. */
export function findTrashedBaseEntry(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
): Promise<{ version: number } | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !UUID.test(entryId) ||
      !(await clientHasPlacePermission(client, "base", baseId, "project.edit"))
    ) {
      return null;
    }
    const [entry] = await selectTrashed(client, baseId, "entry", [entryId]);
    return entry?.table!.id === tableId.toLowerCase()
      ? { version: entry.version }
      : null;
  });
}

/** A link that did not come back, because a field that takes one link has another one by now. */
export type TakenLink = {
  /** The field that names what follows: of the entry, or of the other table when only that has one. */
  field: { id: string; name: string };
  /** What the entry was linked with. */
  kind: "entry" | "task" | "project" | "page";
  id: string;
  name: string | null;
  /** Of a task alone. */
  shortId: string | null;
};
export type RestoredBaseEntry =
  | {
      status: "restored";
      id: string;
      version: number;
      takenLinks: TakenLink[];
      /** How many more there are of what the actor may not see. */
      hiddenTakenLinks: number;
      /** Links whose other entry is in the trash. They come back with it. */
      waitingLinks: number;
      /** Links that ended because the other end was deleted for good. */
      lostLinks: number;
    }
  | EntryRefusal;
export type RestoreBaseEntriesResult =
  Refused | { status: "written"; results: RestoredBaseEntry[] };

type RestoredRow = EntryRow & {
  lost: number;
  waiting: number;
  /** other is null for links into a personal area that the actor does not see, one per field. */
  taken: { field: string; other: string | null }[];
};

/**
 * Takes entries of one table out of the trash, at most MAX_WRITTEN_ENTRIES, with their values, their
 * place in the order and their links. Nothing that was linked meanwhile is changed by it.
 */
export function restoreBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  entries: BaseEntryVersion[],
): Promise<RestoreBaseEntriesResult> {
  return changingBase(actor, (client) =>
    bringBack(client, baseId, tableId, entries),
  );
}

export async function bringBack(
  client: PoolClient,
  baseId: string,
  tableId: string,
  entries: BaseEntryVersion[],
): Promise<RestoreBaseEntriesResult> {
  const { refused, asked } = checkNamed(entries);
  const held = await holdTable(client, baseId, tableId);
  if (held.status !== "ok") return held;
  const { rows } = await client.query<RestoredRow>(
    `SELECT entry_id AS id, place_id AS "baseId", outcome, current_version AS version, lost, waiting, taken
         FROM app.restore_base_entries($1, $2::jsonb)`,
    [tableId, asked],
  );
  await recordEntries(client, held.workspaceId, rows, "restored");
  const found = new Map(
    rows.filter(({ outcome }) => outcome).map((row) => [row.id, row]),
  );
  const named = await selectTaken(
    client,
    rows.flatMap(({ taken }) => taken),
  );
  return {
    status: "written",
    results: entries.map(({ id }, index): RestoredBaseEntry => {
      if (refused[index]) return refused[index];
      const row = found.get(id.toLowerCase())!;
      if (row.outcome !== "restored") {
        return row.outcome === "conflict"
          ? { status: "version_conflict", currentVersion: row.version }
          : { status: "no_entry" };
      }
      const takenLinks = row.taken.flatMap(
        ({ field, other }) => named.get(`${field} ${other}`) ?? [],
      );
      return {
        status: "restored",
        id: row.id,
        version: row.version,
        takenLinks,
        hiddenTakenLinks: row.taken.length - takenLinks.length,
        waitingLinks: row.waiting,
        lostLinks: row.lost,
      };
    }),
  };
}

/** By field and what it led to, only what the actor sees of both. */
async function selectTaken(
  client: PoolClient,
  taken: RestoredRow["taken"],
): Promise<Map<string, TakenLink>> {
  if (taken.length === 0) return new Map();
  const { rows } = await client.query<TakenLink>(
    `SELECT DISTINCT ON (f.id, o.id) json_build_object('id', f.id, 'name', f.name) AS field,
            o.kind, o.id, o.name, CASE WHEN o.kind = 'task' THEN ${shortIdSql("o.id")} END AS "shortId"
       FROM jsonb_to_recordset($1::jsonb) x (field uuid, other uuid)
       JOIN base_field f ON f.id = x.field
      CROSS JOIN LATERAL (
        SELECT 'entry' AS kind, e.id, ${entryNameSql("e", "e.table_id")} AS name FROM base_entry e WHERE e.id = x.other
        UNION ALL SELECT 'task', t.id, t.title FROM task t WHERE t.id = x.other AND t.deleted_at IS NULL
        UNION ALL SELECT 'project', p.id, p.name FROM project p WHERE p.id = x.other
        UNION ALL SELECT 'page', p.id, p.title FROM page p WHERE p.id = x.other AND p.deleted_at IS NULL) o`,
    [JSON.stringify(taken)],
  );
  return new Map(rows.map((link) => [`${link.field.id} ${link.id}`, link]));
}

export type RestoreBaseEntryResult =
  Extract<RestoredBaseEntry, { status: "restored" }> | EntryRefusal | Refused;

/** Takes one entry out of the trash. */
export function restoreBaseEntry(
  actor: Actor,
  baseId: string,
  /** Null for one of any table of the base. */
  tableId: string | null,
  entryId: string,
  version: number,
): Promise<RestoreBaseEntryResult> {
  return changingBase<RestoreBaseEntryResult>(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, "base", baseId, permission);
    if (!(await may("project.view"))) return { status: "not_found" };
    if (!(await may("project.edit"))) return { status: "forbidden" };
    const [entry] = UUID.test(entryId)
      ? await selectTrashed(client, baseId, "entry", [entryId])
      : [];
    if (!entry || (tableId && entry.table!.id !== tableId.toLowerCase())) {
      return { status: "no_entry" };
    }
    const written = await bringBack(client, baseId, entry.table!.id, [
      { id: entryId, version },
    ]);
    if (written.status !== "written") return written;
    return written.results[0]!;
  });
}
