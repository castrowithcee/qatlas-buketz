import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { FilePlace } from "./index";
import { FOLDER_COUNTED_ENTRIES } from "./rules";
import {
  FILE_GUEST,
  FILE_WITH_VERSION,
  FINDING_SQL,
  type Finding,
  type ScanStatus,
} from "./shown";

/**
 * What lies in a folder or at the top of places: folders first, then files, each by name. Needs
 * project.view in the place. Row level security shows a file that the virus scan has not released
 * only to whoever uploaded it, and it counts for nobody else.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileEntry = {
  kind: "folder" | "file";
  id: string;
  name: string;
  /** Of the four only the one of the kind of place it lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  baseId: string | null;
  placeName: string;
  /** The folder it lies in, null at the top of the place. */
  folderId: string | null;
  /** Of a file the current version of its content. */
  version: number;
  /** Of a folder: what lies directly in it, FOLDER_COUNTED_ENTRIES standing for as many or more. */
  entries: number | null;
  /** In bytes. Null for a folder, like the next three. */
  size: number | null;
  contentType: string | null;
  scanStatus: ScanStatus | null;
  /** Why the file is blocked. Only for whoever uploaded it. */
  finding: Finding | null;
  /** Calendar date in UTC. */
  addedOn: string;
  // Who worked when is only shown with project.history, null without it and for what is from another place
  // that keeps its history.
  addedBy: { id: string; name: string } | null;
  addedByToken: string | null;
  /** See StoredFileInfo.createdByGuest. */
  addedByGuest: string | null;
  addedAt: string | null;
};

/** Sort key of the last entry of a page. */
export type FileEntryCursor = {
  kind: FileEntry["kind"];
  name: string;
  id: string;
};
export type FileEntryPage = {
  items: FileEntry[];
  /** Where the next page starts; null on the last page. */
  next: FileEntryCursor | null;
};

type Scope = {
  workspaceId: string;
  /** Null for all that the actor sees. */
  placeIds: string[] | null;
  folderId: string | null;
};

/** The places are few, so that the rights in each are asked once and not per entry. */
const PLACES = `places AS MATERIALIZED (
  SELECT pl.id AS place, pl.project_id, pl.teamspace_id, pl.personal_id, pl.base_id,
         COALESCE(pr.name, ts.name, b.name, app.personal_name(pl.id)) AS place_name,
         app.has_place_permission(pl.id, 'project.history') AS history
    FROM place pl
    LEFT JOIN project pr ON pr.id = pl.id
    LEFT JOIN teamspace ts ON ts.id = pl.id
    LEFT JOIN personal pe ON pe.id = pl.id
    LEFT JOIN base b ON b.id = pl.id
   WHERE pl.workspace_id = $1 AND COALESCE(pr.id, ts.id, pe.id, b.id) IS NOT NULL
     AND ($2::uuid[] IS NULL OR pl.id = ANY ($2::uuid[])))`;

/** SQL: h tells whether the actor may know who added x, a file or folder with its place p, and when. */
const mayKnow = (x: "f" | "d") => `CROSS JOIN LATERAL (
    SELECT p.history AND app.sees_object_past(${x}.id, ${x}.created_at) AS sees OFFSET 0) h`;
/** SQL for who added x and when, with that h. */
const added = (x: "f" | "d") => `
  to_char(${x}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "addedOn",
  CASE WHEN h.sees THEN (SELECT json_build_object('id', u.id, 'name', u.name)
                              FROM auth_user u WHERE u.id = ${x}.created_by) END AS "addedBy",
  CASE WHEN h.sees THEN ${x}.created_by_token END AS "addedByToken",
  ${x === "f" ? `CASE WHEN h.sees THEN ${FILE_GUEST} END` : "NULL"} AS "addedByGuest",
  CASE WHEN h.sees THEN
    to_char(${x}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "addedAt"`;

type Row = { key: string; entry: FileEntry };

type Kind = {
  table: string;
  parent: string;
  columns: string;
  /** What the columns are read from, for the ids of the page p. */
  rows: string;
};

/**
 * One page of a table, whose rows are found per place through the index of its order: with many
 * places or entries nothing is sorted but the candidates of the page.
 */
async function selectKind(
  client: PoolClient,
  { workspaceId, placeIds, folderId }: Scope,
  limit: number,
  after: FileEntryCursor | null,
  { table, parent, columns, rows: from }: Kind,
): Promise<Row[]> {
  const level =
    folderId === null
      ? `x.${parent} IS NULL AND $3::uuid IS NULL`
      : `x.${parent} = $3::uuid`;
  const { rows } = await client.query<Row>(
    `WITH ${PLACES}, page AS MATERIALIZED (
       SELECT p.*, c.id, c.name_key
         FROM places p
        CROSS JOIN LATERAL (
          SELECT x.id, x.name_key FROM ${table} x
           WHERE x.place_id = p.place AND ${level}
             AND ($4::text IS NULL OR (x.name_key, x.id) > ($4::text, $5::uuid))
           ORDER BY x.name_key, x.id LIMIT $6) c
        ORDER BY c.name_key, c.id LIMIT $6)
     SELECT p.name_key AS key,
            (SELECT row_to_json(e) FROM (
               SELECT ${columns}, p.project_id AS "projectId",
                      p.teamspace_id AS "teamspaceId", p.personal_id AS "personalId",
                      p.base_id AS "baseId", p.place_name AS "placeName") e) AS entry
       FROM page p JOIN ${from}
     ORDER BY p.name_key, p.id`,
    [
      workspaceId,
      placeIds,
      folderId,
      after?.name ?? null,
      after?.id ?? null,
      limit,
    ],
  );
  return rows;
}

const FOLDERS: Kind = {
  table: "file_folder",
  parent: "parent_id",
  rows: `file_folder d ON d.id = p.id ${mayKnow("d")}`,
  columns: `'folder' AS kind, d.id, d.name, d.parent_id AS "folderId", d.version,
    LEAST(${FOLDER_COUNTED_ENTRIES}, (
      SELECT count(*) FROM (SELECT 1 FROM file_folder c
                             WHERE c.place_id = d.place_id AND c.parent_id = d.id
                             LIMIT ${FOLDER_COUNTED_ENTRIES}) c)
    + (SELECT count(*) FROM (SELECT 1 FROM file f
                              WHERE f.place_id = d.place_id AND f.folder_id = d.id
                              LIMIT ${FOLDER_COUNTED_ENTRIES}) f))::integer AS entries,
    NULL AS size, NULL AS "contentType", NULL AS "scanStatus", NULL AS finding, ${added("d")}`,
};
const FILES: Kind = {
  table: "file",
  parent: "folder_id",
  rows: `(${FILE_WITH_VERSION}) ON f.id = p.id ${mayKnow("f")}`,
  columns: `'file' AS kind, f.id, v.name, f.folder_id AS "folderId", v.number AS version,
    NULL AS entries, v.size::double precision AS size, v.content_type AS "contentType",
    v.scan_state AS "scanStatus", ${FINDING_SQL} AS finding, ${added("f")}`,
};

/**
 * Null when the actor does not see the workspace or the folder. A place in the filter that it does
 * not see is like an unknown one. Without a folder it is the top of the places.
 */
export function listFileEntries(
  actor: Actor,
  workspaceId: string,
  input: {
    placeIds?: string[] | null;
    folderId?: string | null;
    /** Only these. */
    kind?: FileEntry["kind"];
    limit: number;
    after: FileEntryCursor | null;
  },
): Promise<FileEntryPage | null> {
  const { placeIds = null, folderId = null, kind, limit, after } = input;
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  if (folderId !== null && !UUID.test(folderId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const seen = await client.query(
      folderId === null
        ? "SELECT 1 FROM workspace WHERE id = $1 AND NOT app.is_workspace_deleted(id)"
        : "SELECT 1 FROM file_folder WHERE id = $2 AND workspace_id = $1",
      folderId === null ? [workspaceId] : [workspaceId, folderId],
    );
    if (!seen.rowCount) return null;
    const scope = {
      workspaceId,
      placeIds: placeIds?.filter((id) => UUID.test(id)) ?? null,
      folderId,
    };
    // One extra row tells whether another page follows.
    const wanted = limit + 1;
    const rows: Row[] = [];
    if (kind !== "file" && after?.kind !== "file") {
      rows.push(...(await selectKind(client, scope, wanted, after, FOLDERS)));
    }
    if (kind !== "folder" && rows.length < wanted) {
      const behind = after?.kind === "file" ? after : null;
      const left = wanted - rows.length;
      rows.push(...(await selectKind(client, scope, left, behind, FILES)));
    }
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(({ entry }) => entry),
      next:
        last && rows.length > limit
          ? { kind: last.entry.kind, name: last.key, id: last.entry.id }
          : null,
    };
  });
}

export type FileDetails = FileEntry & {
  /** Calendar date of the current version in UTC. */
  versionOn: string;
};

/** One file as the list shows it. Null when the actor does not see it in this workspace. */
export function getFileDetails(
  actor: Actor,
  workspaceId: string,
  fileId: string,
): Promise<FileDetails | null> {
  if (!UUID.test(workspaceId) || !UUID.test(fileId)) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ file: FileDetails }>(
      `WITH ${PLACES}
       SELECT (SELECT row_to_json(e) FROM (
                 SELECT ${FILES.columns}, p.project_id AS "projectId",
                        p.teamspace_id AS "teamspaceId", p.personal_id AS "personalId",
                        p.base_id AS "baseId", p.place_name AS "placeName",
                        to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "versionOn") e) AS file
         FROM places p JOIN (${FILE_WITH_VERSION}) ON f.place_id = p.place ${mayKnow("f")}
        WHERE f.id = $3`,
      [workspaceId, null, fileId],
    );
    return rows[0]?.file ?? null;
  });
}

export type FilePlaceInfo = FilePlace & {
  name: string;
  /** Whether the actor may put files there: project.edit, and it is not archived. */
  isOpen: boolean;
};

/** The places of the workspace that the actor sees, by name. */
export function listFilePlaces(
  actor: Actor,
  workspaceId: string,
): Promise<FilePlaceInfo[]> {
  if (!UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<FilePlaceInfo>(
      `SELECT pl.id, pl.kind, n.name,
              COALESCE(pr.archived_at, ts.archived_at, b.archived_at) IS NULL
                AND pl.id IN (SELECT app.places_with_permission('project.edit')) AS "isOpen"
         FROM place pl
         LEFT JOIN project pr ON pr.id = pl.id
         LEFT JOIN teamspace ts ON ts.id = pl.id
         LEFT JOIN personal pe ON pe.id = pl.id
         LEFT JOIN base b ON b.id = pl.id
        CROSS JOIN LATERAL (
          SELECT COALESCE(pr.name, ts.name, b.name, app.personal_name(pe.id)) AS name) n
        WHERE pl.workspace_id = $1 AND COALESCE(pr.id, ts.id, pe.id, b.id) IS NOT NULL
        ORDER BY lower(n.name), pl.id`,
      [workspaceId],
    );
    return rows;
  });
}
