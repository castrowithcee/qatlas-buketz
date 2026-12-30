import type { Readable } from "node:stream";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectEntries,
  type EntryInput,
  type EntryPage,
} from "@/lib/db/entries";
import { inScopeSql, type ExportScope } from "@/lib/places/private";
import { getStorage, StorageNotFoundError } from "@/lib/storage";
import { instant, personSql, utcDate } from "@/lib/tasks/sql";
import type { FileFolder } from "./folders";
import { withChatFiles } from "./in-chat";
import { withTemplateFiles } from "./in-template";
import {
  FILE_GUEST,
  FILE_WITH_VERSION,
  seesPastSql,
  versionGuest,
  FINDING_SQL,
  type Finding,
  type ScanStatus,
} from "./shown";

/**
 * The files of a workspace for its export, and their contents for an archive of it. Row level
 * security decides what there is to read.
 */

type Person = { id: string; name: string };

/** Of one version of a file. */
type Content = {
  name: string;
  contentType: string;
  size: number;
  sha256: string;
  scanStatus: ScanStatus;
};

/** The version that the actor would download now, as in StoredFileInfo. */
export type ExportedFile = Content & {
  id: string;
  /** Of these only the one of the kind of place the file lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  baseId: string | null;
  /** Likewise, but only in an export of the own personal area. */
  personalId?: string | null;
  /** Null at the top of its place. */
  folderId: string | null;
  version: number;
  finding: Finding | null;
  updatedOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: Person | null;
  createdByAgent: boolean | null;
  /** See StoredFileInfo.createdByGuest. */
  createdByGuest: string | null;
  updatedBy: Person | null;
  updatedByAgent: boolean | null;
  updatedByGuest: string | null;
};

const CONTENT_COLUMNS = `v.name, v.content_type AS "contentType", v.size::double precision AS size,
  v.sha256, v.scan_state AS "scanStatus"`;

/**
 * The files of a workspace that the actor sees, by id, without those of personal areas and what is in them, or
 * with own only those of the own one, its projects and bases. seesVersions: whether it
 * may also know of the earlier versions, which needs the right to edit and the one to see the history.
 * baseId: only those of this base, whatever the kind of its area.
 */
export function listFilesForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null; baseId?: string },
  scope: ExportScope = "team",
): Promise<{
  items: { file: ExportedFile; seesVersions: boolean }[];
  next: string | null;
}> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const listed = await client.query<{ id: string }>(
      `SELECT f.id FROM file f
        WHERE f.workspace_id = $1
          AND ${input.baseId ? "f.base_id = $4" : inScopeSql(scope, "f.place_id")}
          AND ($2::uuid IS NULL OR f.id > $2::uuid)
        ORDER BY f.id
        LIMIT $3`,
      [
        ...[workspaceId, input.after, input.limit + 1],
        ...(input.baseId ? [input.baseId] : []),
      ],
    );
    const ids = listed.rows.slice(0, input.limit).map(({ id }) => id);
    if (ids.length === 0) return { items: [], next: null };

    const { rows } = await client.query<
      ExportedFile & { seesVersions: boolean }
    >(
      `SELECT f.id, f.project_id AS "projectId", f.teamspace_id AS "teamspaceId", f.base_id AS "baseId", ${scope === "own" ? `f.personal_id AS "personalId",` : ""} f.folder_id AS "folderId", ${CONTENT_COLUMNS},
              v.number AS version, ${FINDING_SQL} AS finding, ${utcDate("v.created_at")} AS "updatedOn",
              CASE WHEN x.first THEN ${instant("f.created_at")} END AS "createdAt",
              CASE WHEN x.current THEN ${instant("v.created_at")} END AS "updatedAt",
              CASE WHEN x.first THEN ${personSql("f.created_by")} END AS "createdBy",
              CASE WHEN x.first THEN f.created_by_token IS NOT NULL END AS "createdByAgent",
              CASE WHEN x.first THEN ${FILE_GUEST} END AS "createdByGuest",
              CASE WHEN x.current THEN ${personSql("v.created_by")} END AS "updatedBy",
              CASE WHEN x.current THEN v.created_by_token IS NOT NULL END AS "updatedByAgent",
              CASE WHEN x.current THEN ${versionGuest("v")} END AS "updatedByGuest",
              f.place_id IN (SELECT app.places_with_permission('project.history'))
                AND f.place_id IN (SELECT app.places_with_permission('project.edit')) AS "seesVersions"
         FROM ${FILE_WITH_VERSION}
        CROSS JOIN LATERAL (
          SELECT ${seesPastSql("f.created_at")} AS first, ${seesPastSql("v.created_at")} AS current OFFSET 0) x
        WHERE f.id = ANY ($1::uuid[])
        ORDER BY f.id`,
      [ids],
    );
    // Never leaves one out without a word.
    if (rows.length !== ids.length) {
      throw new Error("A listed file cannot be read");
    }
    return {
      items: rows.map(({ seesVersions, ...file }) => ({ file, seesVersions })),
      next: listed.rows.length > input.limit ? ids.at(-1)! : null,
    };
  });
}

/**
 * The newest released version of those of these files that the actor sees. A file without one is
 * pending or blocked, and only its uploader sees it. own: only of files in the own personal area.
 */
export async function getFilesForArchive(
  actor: Actor,
  fileIds: string[],
  scope: ExportScope = "team",
): Promise<(Content & { id: string; version: number })[]> {
  if (fileIds.length === 0) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<
      Content & { id: string; version: number }
    >(
      `SELECT f.id, v.number AS version, ${CONTENT_COLUMNS}
         FROM file f JOIN file_version v ON v.file_id = f.id AND v.number = f.version
        WHERE f.id = ANY ($1::uuid[])${scope === "own" ? ` AND ${inScopeSql(scope, "f.place_id")}` : ""}`,
      [fileIds],
    );
    return rows;
  });
}

export type ExportedFileFolder = Omit<
  FileFolder,
  "personalId" | "version" | "path"
> &
  Pick<ExportedFile, "personalId">;

/** The folders for these files, by id: of the same places. baseId: as there. */
export function listFileFoldersForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null; baseId?: string },
  scope: ExportScope = "team",
): Promise<{ items: ExportedFileFolder[]; next: string | null }> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const { rows } = await client.query<ExportedFileFolder>(
      `SELECT d.id, pl.project_id AS "projectId", pl.teamspace_id AS "teamspaceId", pl.base_id AS "baseId",
              ${scope === "own" ? `pl.personal_id AS "personalId",` : ""}
              d.parent_id AS "parentId", d.name
         FROM file_folder d JOIN place pl ON pl.id = d.place_id
        WHERE d.workspace_id = $1
          AND ${input.baseId ? "pl.base_id = $4" : inScopeSql(scope, "pl.id")}
          AND ($2::uuid IS NULL OR d.id > $2::uuid)
        ORDER BY d.id
        LIMIT $3`,
      [
        ...[workspaceId, input.after, input.limit + 1],
        ...(input.baseId ? [input.baseId] : []),
      ],
    );
    const items = rows.slice(0, input.limit);
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

export type ExportedFileVersion = Content & {
  number: number;
  // Null for a version that belongs to the history of another place, where the actor may not see it.
  createdBy: Person | null;
  createdByAgent: boolean | null;
  createdByGuest: string | null;
  createdAt: string | null;
};

/**
 * Every released version of these files, the current one included, oldest first. For files of which
 * the actor may know the earlier ones.
 */
export function listFileVersionsForExport(
  actor: Actor,
  fileIds: string[],
  input: EntryInput,
): Promise<EntryPage<ExportedFileVersion>> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<ExportedFileVersion>(
      client,
      fileIds,
      input,
      {
        columns: `v.number, ${CONTENT_COLUMNS}, CASE WHEN v.sees THEN ${personSql("v.created_by")} END AS "createdBy",
          CASE WHEN v.sees THEN v.created_by_token IS NOT NULL END AS "createdByAgent",
          CASE WHEN v.sees THEN ${versionGuest("v")} END AS "createdByGuest",
          CASE WHEN v.sees THEN ${instant("v.created_at")} END AS "createdAt"`,
        from: `(SELECT x.*, h.sees
                  FROM file_version x
                 CROSS JOIN LATERAL (SELECT app.sees_object_past(x.file_id, x.created_at) AS sees OFFSET 0) h
                 WHERE x.scan_state IN ('clean', 'unscanned')) v`,
        ownerId: "v.file_id",
        key: [["v.number", "integer"]],
      },
    );
    const items = rows.map((row) => {
      const { owner, number, name, contentType, size, sha256 } = row;
      const { scanStatus, createdBy, createdByAgent, createdByGuest } = row;
      return {
        owner,
        entry: {
          ...{ number, name, contentType, size, sha256, scanStatus },
          ...{ createdBy, createdByAgent, createdByGuest },
          createdAt: row.createdAt,
        },
      };
    });
    return { items, next };
  });
}

/** Why the content of a version that the actor saw before is not to be had any more. */
export type MissingContent =
  /** The virus scan found something. Only told to whoever uploaded it. */
  | "blocked"
  /** There is a newer version, and the actor may not read earlier ones. */
  | "replaced"
  /** The file, this version of it or its content is gone or withheld. */
  | "unavailable";

/**
 * The content of one version, with the rights and the result of the virus scan as they are now, as
 * for getDownload. Whoever calls it reads the content to the end or destroys it.
 */
export async function openFileVersion(
  actor: Actor,
  fileId: string,
  version: number,
): Promise<
  | { status: "ok"; name: string; size: number; content: Readable }
  | { status: MissingContent }
> {
  const found = await withActingAccount(actor, async (client) => {
    const select = async () => {
      const { rows } = await client.query<{
        current: number;
        name: string | null;
        size: number;
        scanStatus: ScanStatus;
        storageKey: string;
      }>(
        `SELECT f.version AS current, v.name, v.size::double precision AS size,
                v.scan_state AS "scanStatus", v.storage_key AS "storageKey"
           FROM file f LEFT JOIN file_version v ON v.file_id = f.id AND v.number = $2
          WHERE f.id = $1`,
        [fileId, version],
      );
      return rows[0];
    };
    return (
      (await select()) ??
      (await withChatFiles(client, select)) ??
      withTemplateFiles(client, select)
    );
  });
  if (!found) return { status: "unavailable" };
  const { current, name, size, scanStatus, storageKey } = found;
  if (name === null) {
    return { status: current > version ? "replaced" : "unavailable" };
  }
  if (scanStatus === "blocked") return { status: "blocked" };
  try {
    const content = await getStorage().read(storageKey);
    return { status: "ok", name, size, content };
  } catch (error) {
    if (error instanceof StorageNotFoundError) return { status: "unavailable" };
    throw error;
  }
}
