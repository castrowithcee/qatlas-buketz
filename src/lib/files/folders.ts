import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import { holdBases, lockPlaces } from "@/lib/places/target";
import { recordChange } from "@/lib/sync";
import type { FilePlace } from "./index";
import { recordMovedFiles } from "./moved";
import {
  FILE_NAME_MAX_LENGTH,
  FOLDER_MAX_DEPTH,
  normalizeFileName,
} from "./rules";

/**
 * The folders of a place, a tree that only orders its files. Reading needs project.view in the
 * place, every change project.edit. An archived base keeps its folders as they are. Changes of the
 * tree run one after the other per workspace (app.lock_folder_tree). Moving is in move.ts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileFolder = {
  id: string;
  /** Of the four only the one of the kind of place the folder lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  baseId: string | null;
  /** Null at the top of the place. */
  parentId: string | null;
  name: string;
  version: number;
  /** The folders it lies in, the outermost first. */
  path: { id: string; name: string }[];
};

/** Before app.lock_places and the lock of any folder. */
export async function lockFolderTree(
  client: PoolClient,
  workspaceId: string,
): Promise<void> {
  await client.query("SELECT app.lock_folder_tree($1)", [workspaceId]);
}

/** The folder and those it lies in, itself first. Empty when the actor does not see it. */
export async function selectFoldersAbove(
  client: PoolClient,
  folderId: string,
): Promise<{ id: string; placeId: string }[]> {
  const { rows } = await client.query<{ id: string; placeId: string }>(
    `WITH RECURSIVE above (id, place_id, parent_id, depth) AS (
       SELECT id, place_id, parent_id, 1 FROM file_folder WHERE id = $1
       UNION ALL
       SELECT d.id, d.place_id, d.parent_id, a.depth + 1
         FROM above a JOIN file_folder d ON d.id = a.parent_id
     )
     SELECT id, place_id AS "placeId" FROM above ORDER BY depth`,
    [folderId],
  );
  return rows;
}

type FolderRow = FileFolder & {
  workspaceId: string;
  placeId: string;
  placeKind: PlaceKind;
};

async function selectFolder(
  client: PoolClient,
  folderId: string,
): Promise<FolderRow | null> {
  const { rows } = await client.query<FolderRow>(
    `SELECT d.id, d.workspace_id AS "workspaceId", d.place_id AS "placeId", p.kind AS "placeKind",
            p.project_id AS "projectId", p.teamspace_id AS "teamspaceId",
            p.personal_id AS "personalId", p.base_id AS "baseId",
            d.parent_id AS "parentId", d.name, d.version,
            (WITH RECURSIVE above (id, name, parent_id, depth) AS (
               SELECT x.id, x.name, x.parent_id, 1 FROM file_folder x WHERE x.id = d.parent_id
               UNION ALL
               SELECT x.id, x.name, x.parent_id, a.depth + 1
                 FROM above a JOIN file_folder x ON x.id = a.parent_id
             )
             SELECT COALESCE(json_agg(json_build_object('id', a.id, 'name', a.name)
                                      ORDER BY a.depth DESC), '[]'::json) FROM above a) AS path
       FROM file_folder d JOIN place p ON p.id = d.place_id
      WHERE d.id = $1`,
    [folderId],
  );
  return rows[0] ?? null;
}

const toFolder = ({
  id,
  projectId,
  teamspaceId,
  personalId,
  baseId,
  parentId,
  name,
  version,
  path,
}: FolderRow): FileFolder => ({
  id,
  projectId,
  teamspaceId,
  personalId,
  baseId,
  parentId,
  name,
  version,
  path,
});

/** Null when the actor does not see its place. */
export function getFileFolder(
  actor: Actor,
  folderId: string,
): Promise<FileFolder | null> {
  if (!UUID.test(folderId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const folder = await selectFolder(client, folderId);
    return folder && toFolder(folder);
  });
}

type Denied = { status: "not_found" | "forbidden" };
type Archived = { status: "archived" };
type InvalidName = { status: "invalid"; field: "name"; message: string };
const INVALID_NAME: InvalidName = {
  status: "invalid",
  field: "name",
  message: `The name is empty, longer than ${FILE_NAME_MAX_LENGTH} characters or holds a slash, backslash or control character.`,
};

const record = (
  client: PoolClient,
  folder: Pick<FolderRow, "id" | "workspaceId" | "placeId" | "version">,
  kind: "upsert" | "delete",
) =>
  recordChange(client, {
    workspaceId: folder.workspaceId,
    projectId: folder.placeId,
    objectType: "file_folder",
    objectId: folder.id,
    kind,
    version: folder.version,
  });

export type CreateFolderResult =
  | { status: "created"; folder: FileFolder }
  | Denied
  | InvalidName
  | {
      status:
        | "archived"
        /** No folder of this place. */
        | "unknown_parent"
        /** It would lie deeper than FOLDER_MAX_DEPTH. */
        | "too_deep";
    };

/** A new folder at the top of the place or in another folder. Equal names are no conflict. */
export function createFileFolder(
  actor: Actor,
  place: FilePlace,
  input: { name: string; parentId?: string | null },
): Promise<CreateFolderResult> {
  const name = normalizeFileName(input.name);
  const parentId = input.parentId ?? null;
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    if (name === null) return INVALID_NAME;
    const found = await client.query<{ id: string; workspaceId: string }>(
      `SELECT id, workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [place.id],
    );
    const { id: placeId, workspaceId } = found.rows[0]!;
    await lockFolderTree(client, workspaceId);
    await lockPlaces(client, [placeId]);
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT app.place_takes_files($1) AS open",
      [placeId],
    );
    if (!rows[0]!.open) return { status: "archived" as const };
    if (parentId !== null) {
      const above = UUID.test(parentId)
        ? await selectFoldersAbove(client, parentId)
        : [];
      if (above[0]?.placeId !== placeId) {
        return { status: "unknown_parent" as const };
      }
      if (above.length >= FOLDER_MAX_DEPTH) {
        return { status: "too_deep" as const };
      }
    }
    const added = await client.query<{ id: string }>(
      `INSERT INTO file_folder
         (workspace_id, place_id, parent_id, name, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        workspaceId,
        placeId,
        parentId,
        name,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    const folder = (await selectFolder(client, added.rows[0]!.id))!;
    await record(client, folder, "upsert");
    return { status: "created" as const, folder: toFolder(folder) };
  });
}

/** The folder under the lock of its tree, if the actor may edit it. */
async function lockFolder(
  client: PoolClient,
  folderId: string,
): Promise<{ status: "ok"; folder: FolderRow } | Denied | Archived> {
  if (!UUID.test(folderId)) return { status: "not_found" };
  await client.query(
    "SELECT app.lock_folder_tree(workspace_id) FROM file_folder WHERE id = $1",
    [folderId],
  );
  const folder = await selectFolder(client, folderId);
  if (!folder) return { status: "not_found" };
  const editable = await clientHasPlacePermission(
    client,
    folder.placeKind,
    folder.placeId,
    "project.edit",
  );
  if (!editable) return { status: "forbidden" };
  if (folder.placeKind === "base") {
    await lockPlaces(client, [folder.placeId]);
    if (!(await holdBases(client, [folder.placeId]))) {
      return { status: "archived" };
    }
  }
  return { status: "ok", folder };
}

export type RenameFolderResult =
  | {
      status: "renamed";
      folder: FileFolder;
      /** For the way back. */
      before: { name: string };
    }
  | Denied
  | Archived
  | InvalidName
  | VersionConflict;

export function renameFileFolder(
  actor: Actor,
  folderId: string,
  input: { version: number; name: string },
): Promise<RenameFolderResult> {
  const name = normalizeFileName(input.name);
  return withActingAccount(actor, async (client) => {
    const found = await lockFolder(client, folderId);
    if (found.status !== "ok") return found;
    if (name === null) return INVALID_NAME;
    const { id, name: before } = found.folder;
    const conflict = await lockVersion(
      client,
      "file_folder",
      id,
      input.version,
    );
    if (conflict) return conflict;
    if (name !== before) {
      await client.query("UPDATE file_folder SET name = $2 WHERE id = $1", [
        id,
        name,
      ]);
    }
    const folder = (await selectFolder(client, id))!;
    if (name !== before) await record(client, folder, "upsert");
    return {
      status: "renamed" as const,
      folder: toFolder(folder),
      before: { name: before },
    };
  });
}

export type DeleteFolderResult =
  /** The folder as it was: the way back is a new one like it. */
  | { status: "deleted"; folder: FileFolder }
  | Denied
  | Archived
  | { status: "not_empty" };

/**
 * Deletes a folder for good. Only one in which the actor sees nothing: that somebody else has a file
 * in it which the virus scan has not released is not told, that file goes to the top of the place.
 */
export function deleteFileFolder(
  actor: Actor,
  folderId: string,
): Promise<DeleteFolderResult> {
  return withActingAccount(actor, async (client) => {
    const found = await lockFolder(client, folderId);
    if (found.status !== "ok") return found;
    const { folder } = found;
    await lockPlaces(client, [folder.placeId]);
    const { rows } = await client.query<{ loose: string[] | null }>(
      "SELECT app.delete_file_folder($1) AS loose",
      [folder.id],
    );
    const { loose } = rows[0]!;
    if (loose === null) return { status: "not_empty" as const };
    await record(client, folder, "delete");
    await recordMovedFiles(client, loose, folder.placeId, folder.placeId);
    return { status: "deleted" as const, folder: toFolder(folder) };
  });
}
