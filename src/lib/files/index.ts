import type { Readable } from "node:stream";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import { getStorage, type ByteRange } from "@/lib/storage";
import { withChatFiles } from "./in-chat";
import { withTemplateFiles } from "./in-template";
import {
  FILE_GUEST,
  FILE_WITH_VERSION,
  FINDING_SQL,
  seesPastSql,
  versionGuest,
  type Finding,
  type ScanStatus,
} from "./shown";

export * from "./attachments";
export * from "./copy";
export * from "./copy-items";
export * from "./dispensable";
export * from "./embedded";
export * from "./entries";
export * from "./export";
export * from "./folders";
export * from "./html";
export * from "./html-run";
export * from "./move";
export * from "./moved";
export * from "./opens";
export * from "./preview";
export * from "./rename";
export * from "./rules";
export * from "./scan";
export * from "./states";
export * from "./trash";
export * from "./upload";
export * from "./usages";
export * from "./versions";
export { cleanUpFiles } from "./cleanup";
export * from "./text";

/**
 * The files of a place: a project, a teamspace, a personal area or a base. Reading and downloading
 * needs project.view there, uploading project.edit (see upload.ts). Until the virus scan has released a
 * version, everybody but its uploader keeps seeing the one before, or no file at all. The storage key
 * stays inside this module.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FilePlace = { kind: PlaceKind; id: string };

export type StoredFileInfo = {
  id: string;
  /** Of the four only the one of the kind of place the file lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  baseId: string | null;
  /** Null at the top of the place. */
  folderId: string | null;
  name: string;
  /** Determined from the content. */
  contentType: string;
  /** In bytes. */
  size: number;
  sha256: string;
  version: number;
  scanStatus: ScanStatus;
  /** Only for whoever uploaded it. */
  finding: Finding | null;
  /** Calendar date of the current version in UTC. */
  updatedOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdBy: string | null;
  createdByToken: string | null;
  /** The name of a guest of a board, who has no account. Empty once the board is gone for good. */
  createdByGuest: string | null;
  createdAt: string | null;
  updatedBy: string | null;
  updatedByToken: string | null;
  updatedByGuest: string | null;
  updatedAt: string | null;
};
export type FileField = keyof StoredFileInfo;

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const ofFirst = (value: string) =>
  `CASE WHEN ${seesPastSql("f.created_at")} THEN ${value} END`;
const ofCurrent = (value: string) =>
  `CASE WHEN ${seesPastSql("v.created_at")} THEN ${value} END`;

const FIELD_SQL: Record<FileField, string> = {
  id: "f.id",
  projectId: "f.project_id",
  teamspaceId: "f.teamspace_id",
  personalId: "f.personal_id",
  baseId: "f.base_id",
  folderId: "f.folder_id",
  name: "v.name",
  contentType: "v.content_type",
  // The driver returns bigint as text.
  size: "v.size::double precision",
  sha256: "v.sha256",
  version: "v.number",
  scanStatus: "v.scan_state",
  finding: FINDING_SQL,
  updatedOn: "to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdBy: ofFirst("f.created_by"),
  createdByToken: ofFirst("f.created_by_token"),
  createdByGuest: ofFirst(FILE_GUEST),
  createdAt: ofFirst(instant("f.created_at")),
  updatedBy: ofCurrent("v.created_by"),
  updatedByToken: ofCurrent("v.created_by_token"),
  updatedByGuest: ofCurrent(versionGuest("v")),
  updatedAt: ofCurrent(instant("v.created_at")),
};
const FIELDS = Object.keys(FIELD_SQL) as FileField[];

const columns = (fields: readonly FileField[]) =>
  fields.map((field) => `${FIELD_SQL[field]} AS "${field}"`).join(", ");

export async function selectFile(
  client: PoolClient,
  fileId: string,
  fields: readonly FileField[] = FIELDS,
): Promise<Partial<StoredFileInfo> | null> {
  const result = await client.query<Partial<StoredFileInfo>>(
    `SELECT ${columns(fields)} FROM ${FILE_WITH_VERSION} WHERE f.id = $1`,
    [fileId],
  );
  return result.rows[0] ?? null;
}

/** The named fields of a file; null when the actor does not see its place. */
export function getFile(
  actor: Actor,
  fileId: string,
  fields?: readonly FileField[],
): Promise<Partial<StoredFileInfo> | null> {
  if (!UUID.test(fileId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectFile(client, fileId, fields),
  );
}

/** Sort key of the last entry of a page. */
export type FileCursor = { name: string; id: string };
export type FilePage = {
  items: Partial<StoredFileInfo>[];
  /** Where the next page starts; null on the last page. */
  next: FileCursor | null;
};

// Only the start of the name, so that the cursor stays short. Indexed in this form.
export const NAME_KEY = "lower(left(f.name, 60))";

const PLACE_COLUMN: Record<PlaceKind, string> = {
  project: "f.project_id",
  teamspace: "f.teamspace_id",
  personal: "f.personal_id",
  base: "f.base_id",
};

/**
 * The files of a place by name, with name only those whose name contains it, whatever the case.
 * Null when the actor does not see the place.
 */
export function listFilesPage(
  actor: Actor,
  place: FilePlace,
  input: {
    limit: number;
    after: FileCursor | null;
    fields: readonly FileField[];
    name?: string;
  },
): Promise<FilePage | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(
        client,
        place.kind,
        place.id,
        "project.view",
      ))
    ) {
      return null;
    }
    const wanted = input.name?.trim().normalize("NFC") ?? "";
    // Postgres takes no NUL, and no name contains one.
    if (wanted.includes("\0")) return { items: [], next: null };
    // One extra row tells whether another page follows.
    const result = await client.query<{
      id: string;
      key: string;
      json: Partial<StoredFileInfo>;
    }>(
      `SELECT f.id, ${NAME_KEY} AS key,
              (SELECT row_to_json(x) FROM (SELECT ${columns(input.fields)}) x) AS json
         FROM ${FILE_WITH_VERSION}
        WHERE ${PLACE_COLUMN[place.kind]} = $1
          AND ($2::text IS NULL OR (${NAME_KEY}, f.id) > ($2::text, $3::uuid))
          AND v.name ILIKE $5
        ORDER BY ${NAME_KEY}, f.id
        LIMIT $4`,
      [
        place.id,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        `%${wanted.replace(/[\\%_]/g, "\\$&")}%`,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ json }) => json),
      next:
        last && result.rows.length > input.limit
          ? { name: last.key, id: last.id }
          : null,
    };
  });
}

export type DownloadableFile = {
  name: string;
  contentType: string;
  version: number;
  /** In bytes. */
  size: number;
  /** Opens the content, which whoever calls it must read to the end or destroy. */
  open(range?: ByteRange): Promise<Readable>;
};

export type DownloadResult =
  | { status: "ok"; file: DownloadableFile & { scanStatus: ScanStatus } }
  | { status: "not_found" }
  /** Only told to whoever uploaded it, for everybody else the file does not exist. */
  | { status: "blocked"; threat: string };

/** The version of a file that the actor sees, for its download. Also of a file of the chat, for whoever reads its message, and of a template, for whoever sees that. */
export async function getDownload(
  actor: Actor,
  fileId: string,
): Promise<DownloadResult> {
  if (!UUID.test(fileId)) return { status: "not_found" };
  const file = await withActingAccount(actor, async (client) => {
    const select = async () => {
      const result = await client.query<
        Omit<DownloadableFile, "open"> & {
          scanStatus: ScanStatus;
          storageKey: string;
          threat: string | null;
        }
      >(
        `SELECT ${columns(["name", "contentType", "version", "size", "scanStatus"])}, v.storage_key AS "storageKey", v.threat
           FROM ${FILE_WITH_VERSION} WHERE f.id = $1`,
        [fileId],
      );
      return result.rows[0];
    };
    return (
      (await select()) ??
      (await withChatFiles(client, select)) ??
      withTemplateFiles(client, select)
    );
  });
  if (!file) return { status: "not_found" };
  const { storageKey, threat, ...info } = file;
  if (threat !== null) return { status: "blocked", threat };
  return {
    status: "ok",
    file: { ...info, open: (range) => getStorage().read(storageKey, range) },
  };
}
