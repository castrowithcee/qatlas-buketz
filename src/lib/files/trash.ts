import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import {
  checkTarget,
  holdBases,
  inArchivedBaseSql,
  lockPlaces,
  type PlaceReader,
} from "@/lib/places/target";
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
import { lockFolderTree } from "./folders";
import type { FilePlace } from "./index";
import {
  compareItemReaders,
  findKeepingTasks,
  selectUsages,
  type AttachedRefusal,
  type UsageSummary,
} from "./move";
import { recordTrashedFiles } from "./moved";
import { FILE_MOVE_MAX_ITEMS } from "./rules";
import {
  FILE_WITH_VERSION,
  FINDING_SQL,
  type Finding,
  type ScanStatus,
} from "./shown";

/**
 * The trash for files. The database hides a deleted file from everybody and everything, only the
 * operations here reach it, and only with project.edit in its place. When the time its workspace
 * keeps the trash is over (app.trash_until), the worker deletes it for good. In an archived base
 * nothing is deleted or restored.
 *
 * What points to a file stays: attachments and blocks of pages show nothing of it meanwhile and
 * work again once it is back. Several files are deleted or restored all or none.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.file_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type TrashedFile = {
  id: string;
  name: string;
  /** In bytes. */
  size: number;
  contentType: string;
  scanStatus: ScanStatus;
  /** Only for whoever uploaded it. */
  finding: Finding | null;
  /** The folder it returns to. Null for the top of the place, also when the folder is gone. */
  folderId: string | null;
  /** Null without project.history, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** Of its content. */
  version: number;
};
const SEES =
  "f.place_id IN (SELECT app.places_with_permission('project.history'))";
const forHistory = (value: string) => `CASE WHEN ${SEES} THEN ${value} END`;
const COLUMNS = `f.id, v.name, v.size::double precision AS size, v.content_type AS "contentType",
  v.scan_state AS "scanStatus", ${FINDING_SQL} AS finding, f.folder_id AS "folderId",
  ${forHistory(instant("f.deleted_at"))} AS "deletedAt",
  ${utcDate("f.deleted_at")} AS "deletedOn",
  ${forHistory(entryActor("f", "deleted_by", "deleted_token_name"))} AS "deletedBy",
  CASE WHEN ${SEES} THEN ${restorableUntil("f.workspace_id", "f.deleted_at")}
       ELSE ${restorableDay("f.workspace_id", "f.deleted_at")} END AS "restorableUntil",
  v.number AS version`;

/**
 * The time of the deletion and the id of the last file of a part: in microseconds with
 * project.history in the place, else only its day.
 */
export type FileTrashCursor = { key: string; id: string };
export type ListFileTrashResult =
  | { status: "ok"; items: TrashedFile[]; next: FileTrashCursor | null }
  | { status: "not_found" | "forbidden" };

/** The deleted files of a place that can still be restored, the last deleted one first. */
export function listTrashedFiles(
  actor: Actor,
  place: FilePlace,
  input: { limit: number; after: FileTrashCursor | null },
): Promise<ListFileTrashResult> {
  return withActingAccount(actor, async (client) => {
    const may = (
      permission: "project.view" | "project.edit" | "project.history",
    ) => clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const key = (await may("project.history"))
      ? micros("f.deleted_at")
      : utcDayKey("f.deleted_at");
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedFile }>(
        `SELECT ${key}::text AS key,
                (SELECT row_to_json(x) FROM (SELECT ${COLUMNS}) x) AS json
           FROM ${FILE_WITH_VERSION}
          WHERE f.place_id = $1 AND f.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR (${key}, f.id) < ($2::bigint, $3::uuid))
          ORDER BY ${key} DESC, f.id DESC
          LIMIT $4`,
        [
          place.id,
          input.after?.key ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      status: "ok" as const,
      items: items.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

/** Each once and in the form of the database, or why the request cannot be right. */
function checkIds(
  fileIds: string[],
): { status: "ok"; ids: string[] } | { status: "not_found" | "too_many" } {
  const ids = [...new Set(fileIds.map((id) => id.toLowerCase()))];
  if (ids.length > FILE_MOVE_MAX_ITEMS) return { status: "too_many" };
  return ids.length > 0 && ids.every((id) => UUID.test(id))
    ? { status: "ok", ids }
    : { status: "not_found" };
}

/** What a deletion or restoration has to know of a file `f`. */
export type Item = {
  id: string;
  workspaceId: string;
  placeId: string;
  isInArchivedBase: boolean;
};
export const ITEM = `f.id, f.workspace_id AS "workspaceId", f.place_id AS "placeId",
  ${inArchivedBaseSql("f.place_id")} AS "isInArchivedBase"`;
export const placesOf = (items: Item[]) => [
  ...new Set(items.map(({ placeId }) => placeId)),
];

export type FileDeletionRefusal = {
  status:
    /** One of them does not exist for the actor, or is in the trash already. */
    | "not_found"
    /** The actor may not edit where one of them lies. */
    | "forbidden"
    /** One of them lies in an archived base. */
    | "archived"
    /** More than FILE_MOVE_MAX_ITEMS. */
    | "too_many"
    /** One of them has moved to another place just now. */
    | "elsewhere";
};

async function selectDeletion(
  client: PoolClient,
  ids: string[],
): Promise<
  | { status: "ok"; items: Item[] }
  | { status: "not_found" | "forbidden" | "archived" }
> {
  const { rows } = await client.query<Item & { isEditable: boolean }>(
    `SELECT ${ITEM},
            f.place_id IN (SELECT app.places_with_permission('project.edit')) AS "isEditable"
       FROM file f WHERE f.id = ANY ($1::uuid[]) AND f.deleted_at IS NULL`,
    [ids],
  );
  if (rows.length < ids.length) return { status: "not_found" };
  if (rows.some(({ isEditable }) => !isEditable)) {
    return { status: "forbidden" };
  }
  return rows.some(({ isInArchivedBase }) => isInArchivedBase)
    ? { status: "archived" }
    : { status: "ok", items: rows };
}

/**
 * From the outside in, see app.file_folder: the trees and places, so that no folder goes and no base
 * is archived meanwhile.
 */
export async function lockAround(
  client: PoolClient,
  items: Item[],
  placeIds: string[],
): Promise<void> {
  const workspaces = new Set(items.map(({ workspaceId }) => workspaceId));
  for (const id of [...workspaces].sort()) await lockFolderTree(client, id);
  await lockPlaces(client, placeIds);
  await holdBases(client, placeIds);
}

/** Where the files are used, and until when they could be restored. Refused like the deletion. */
export function previewFileDeletion(
  actor: Actor,
  fileIds: string[],
): Promise<
  | {
      status: "ok";
      files: number;
      usages: UsageSummary;
      /** Of the first one that goes. Null while nothing ends it. */
      restorableUntil: string | null;
    }
  | FileDeletionRefusal
> {
  const checked = checkIds(fileIds);
  if (checked.status !== "ok") return Promise.resolve(checked);
  const { ids } = checked;
  return withActingAccount(actor, async (client) => {
    const found = await selectDeletion(client, ids);
    if (found.status !== "ok") return found;
    const { rows } = await client.query<{ until: string | null }>(
      `SELECT ${instant("NULLIF(min(app.trash_until(w.id, now())), 'infinity')")} AS until
         FROM unnest($1::uuid[]) AS w (id)`,
      [found.items.map(({ workspaceId }) => workspaceId)],
    );
    return {
      status: "ok" as const,
      files: ids.length,
      usages: await selectUsages(client, ids),
      restorableUntil: rows[0]!.until,
    };
  });
}

function expectAll(result: { rowCount: number | null }, ids: string[]): void {
  if (result.rowCount !== ids.length) {
    throw new Error("Not every file was changed");
  }
}

/** Holds off whoever attaches a file, adds a version or makes a page name it. After lockAround. */
export async function lockFiles(
  client: PoolClient,
  ids: string[],
): Promise<void> {
  await client.query(
    "SELECT 1 FROM file WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE",
    [ids],
  );
}

/** The deletion itself, once everything is locked and checked. */
export async function trashLockedFiles(
  client: PoolClient,
  ids: string[],
): Promise<TrashedFile[]> {
  const files = await withTrash(client, async () => {
    expectAll(
      await client.query(
        "UPDATE file SET deleted_at = (SELECT clock_timestamp()) WHERE id = ANY ($1::uuid[])",
        [ids],
      ),
      ids,
    );
    const { rows } = await client.query<TrashedFile>(
      `SELECT ${COLUMNS} FROM ${FILE_WITH_VERSION}
        WHERE f.id = ANY ($1::uuid[]) ORDER BY f.name_key, f.id`,
      [ids],
    );
    return rows;
  });
  await recordTrashedFiles(client, ids, "delete");
  return files;
}

/** Puts files into the trash of their places. Needs project.edit there. */
export function deleteFiles(
  actor: Actor,
  fileIds: string[],
): Promise<{ status: "deleted"; files: TrashedFile[] } | FileDeletionRefusal> {
  const checked = checkIds(fileIds);
  if (checked.status !== "ok") return Promise.resolve(checked);
  const { ids } = checked;
  return withActingAccount(actor, async (client) => {
    const before = await selectDeletion(client, ids);
    if (before.status !== "ok") return before;
    const locked = placesOf(before.items);
    await lockAround(client, before.items, locked);
    await lockFiles(client, ids);
    const found = await selectDeletion(client, ids);
    if (found.status !== "ok") return found;
    if (placesOf(found.items).some((id) => !locked.includes(id))) {
      return { status: "elsewhere" as const };
    }
    const files = await trashLockedFiles(client, ids);
    return { status: "deleted" as const, files };
  });
}

export type FileRestorationRefusal =
  | {
      status:
        /** One of them is not in the trash of a place that the actor may edit in, or no longer. */
        | "not_found"
        | "too_many"
        /** No place of their workspace that the actor sees. */
        | "place_not_found"
        | "place_forbidden"
        /** The target, or a base in which one of them lies. */
        | "archived"
        | "elsewhere";
    }
  | AttachedRefusal;

/** Needs the open trash. Without a target every file returns to where it was. */
async function selectRestoration(
  client: PoolClient,
  ids: string[],
  target: FilePlace | undefined,
): Promise<
  { status: "ok"; items: Item[]; leaving: string[] } | FileRestorationRefusal
> {
  const { rows: items } = await client.query<Item>(
    `SELECT ${ITEM} FROM file f WHERE f.id = ANY ($1::uuid[]) AND f.deleted_at IS NOT NULL`,
    [ids],
  );
  if (items.length < ids.length) return { status: "not_found" };
  if (items.some(({ isInArchivedBase }) => isInArchivedBase)) {
    return { status: "archived" };
  }
  if (!target) return { status: "ok", items, leaving: [] };
  const { workspaceId } = items[0]!;
  const place = await checkTarget(client, workspaceId, target);
  if (place.status !== "ok") return place;
  if (items.some((item) => item.workspaceId !== workspaceId)) {
    return { status: "place_not_found" };
  }
  const leaving = items
    .filter(({ placeId }) => placeId !== target.id)
    .map(({ id }) => id);
  if (leaving.length > 0) {
    if (place.archived) return { status: "archived" };
    const attached = await findKeepingTasks(
      client,
      { files: leaving, folders: [] },
      target.id,
    );
    if (attached) return attached;
  }
  return { status: "ok", items, leaving };
}

const normalizeTarget = (target: FilePlace | undefined) =>
  target && { kind: target.kind, id: target.id.toLowerCase() };

export type RestoredFile = {
  id: string;
  name: string;
  placeKind: PlaceKind;
  placeId: string;
  folderId: string | null;
};

/**
 * Takes files out of the trash. Without a target each returns to its place and folder, or to the top
 * when the folder is gone. Another place is like a move there: project.edit in both, the attachments
 * go along or refuse it, and the files lie at its top. A blocked file stays blocked.
 */
export function restoreFiles(
  actor: Actor,
  fileIds: string[],
  target?: FilePlace,
): Promise<
  { status: "restored"; files: RestoredFile[] } | FileRestorationRefusal
> {
  const checked = checkIds(fileIds);
  if (checked.status !== "ok") return Promise.resolve(checked);
  const { ids } = checked;
  const place = normalizeTarget(target);
  return withActingAccount(actor, async (client) => {
    const restored = await withTrash(client, async () => {
      const before = await selectRestoration(client, ids, place);
      if (before.status !== "ok") return before;
      const locked = placesOf(before.items);
      if (place) locked.push(place.id);
      await lockAround(client, before.items, locked);
      // Holds off the archiving. The answer comes with the next look.
      if (place) {
        await client.query("SELECT app.place_takes_files($1)", [place.id]);
      }
      await client.query("SELECT app.hold_moving_files($1, '{}')", [ids]);
      const found = await selectRestoration(client, ids, place);
      if (found.status !== "ok") return found;
      if (placesOf(found.items).some((id) => !locked.includes(id))) {
        return { status: "elsewhere" as const };
      }
      const { leaving } = found;
      const staying = ids.filter((id) => !leaving.includes(id));
      expectAll(
        await client.query(
          "UPDATE file SET deleted_at = NULL WHERE id = ANY ($1::uuid[])",
          [staying],
        ),
        staying,
      );
      if (leaving.length > 0) {
        await client.query("SELECT app.restore_files($1, $2)", [
          leaving,
          place!.id,
        ]);
      }
      return found;
    });
    if (restored.status !== "ok") return restored;
    const { rows: files } = await client.query<RestoredFile>(
      `SELECT f.id, f.name, p.kind AS "placeKind", f.place_id AS "placeId",
              f.folder_id AS "folderId"
         FROM file f JOIN place p ON p.id = f.place_id
        WHERE f.id = ANY ($1::uuid[]) ORDER BY f.name_key, f.id`,
      [ids],
    );
    await recordTrashedFiles(client, ids, "upsert");
    return { status: "restored" as const, files };
  });
}

export type FileRestorationPreview =
  | {
      status: "ok";
      files: number;
      /** Who sees the target but not every place they were deleted in. */
      newReaders: PlaceReader[];
      /** Whether somebody who saw one of them there would not see it any more. */
      losesAccess: boolean;
      /** Pages and tasks that show the files again. */
      usages: UsageSummary;
    }
  | FileRestorationRefusal;

/** What the restoration would do. Refused like it, changes nothing. */
export async function previewFileRestoration(
  actor: Actor,
  fileIds: string[],
  target?: FilePlace,
): Promise<FileRestorationPreview> {
  const checked = checkIds(fileIds);
  if (checked.status !== "ok") return checked;
  const { ids } = checked;
  const place = normalizeTarget(target);
  return withActingAccount(actor, (client) =>
    withTrash(client, async () => {
      const plan = await selectRestoration(client, ids, place);
      if (plan.status !== "ok") return plan;
      return {
        status: "ok" as const,
        files: ids.length,
        ...(place
          ? await compareItemReaders(client, plan.items, place.id)
          : { newReaders: [], losesAccess: false }),
        usages: await selectUsages(client, ids),
      };
    }),
  );
}

/**
 * Deletes for good what has been in the trash for as long as its workspace keeps it, its contents
 * included. For the worker: it acts for no account, and to such a transaction the policies show
 * nothing but these files.
 */
export async function purgeTrashedFiles(): Promise<void> {
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM file
      WHERE deleted_at IS NOT NULL AND app.trash_until(workspace_id, deleted_at) <= now()
      ORDER BY deleted_at`,
  );
  // One transaction each: recording locks the sequence of the workspace.
  for (const { id } of rows) await query("SELECT app.purge_file($1)", [id]);
}
