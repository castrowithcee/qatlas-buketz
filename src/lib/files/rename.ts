import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import { holdBases, lockPlaces } from "@/lib/places/target";
import { recordFileChange } from "@/lib/sync";
import { selectFile, type StoredFileInfo } from "./index";
import { FILE_NAME_MAX_LENGTH, normalizeFileName } from "./rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RenameFileResult =
  | {
      status: "renamed";
      file: StoredFileInfo;
      /** For the way back. */
      before: { name: string };
    }
  /** archived: a base that is keeps its files as they are. */
  | { status: "not_found" | "forbidden" | "archived" }
  | { status: "invalid"; field: "name"; message: string }
  /** Somebody else has renamed the file, by hand or with a new version. */
  | { status: "name_conflict"; currentName: string };

/**
 * Gives a file another name without a new version. currentName is the one the change is based on: a
 * name does not raise the version. Needs project.edit in the place of the file. A version that is
 * uploaded later without a name keeps the new one, see app.rename_file.
 */
export function renameFile(
  actor: Actor,
  fileId: string,
  input: { name: string; currentName: string },
): Promise<RenameFileResult> {
  if (!UUID.test(fileId)) return Promise.resolve({ status: "not_found" });
  const name = normalizeFileName(input.name);
  return withActingAccount(actor, async (client) => {
    const found = await selectNamed(client, fileId);
    if (!found) return { status: "not_found" as const };
    const placeId = placeOf(found);
    const kind =
      found.projectId !== null
        ? "project"
        : found.teamspaceId !== null
          ? "teamspace"
          : found.personalId !== null
            ? "personal"
            : "base";
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.edit"))
    ) {
      return { status: "forbidden" as const };
    }
    if (name === null) {
      return {
        status: "invalid" as const,
        field: "name" as const,
        message: `The name is empty, longer than ${FILE_NAME_MAX_LENGTH} characters or holds a slash, backslash or control character.`,
      };
    }
    // The index of the search locks the workspace too, which goes before the file.
    await lockPlaces(client, [placeId]);
    if (!(await holdBases(client, [placeId]))) {
      return { status: "archived" as const };
    }
    await client.query("SELECT 1 FROM file WHERE id = $1 FOR UPDATE", [fileId]);
    const now = await selectNamed(client, fileId);
    // It may have gone to a place that the actor does not see, or to another one that is not locked.
    if (!now) return { status: "not_found" as const };
    if (now.name !== input.currentName || placeOf(now) !== placeId) {
      return { status: "name_conflict" as const, currentName: now.name };
    }
    if (name !== now.name) {
      const { rows } = await client.query<{ version: number }>(
        "SELECT app.rename_file($1, $2) AS version",
        [fileId, name],
      );
      await recordFileChange(client, { fileId, version: rows[0]!.version });
    }
    return {
      status: "renamed" as const,
      file: (await selectFile(client, fileId)) as StoredFileInfo,
      before: { name: now.name },
    };
  });
}

type Named = Pick<
  StoredFileInfo,
  "projectId" | "teamspaceId" | "personalId" | "baseId" | "name"
>;
const placeOf = ({ projectId, teamspaceId, personalId, baseId }: Named) =>
  (projectId ?? teamspaceId ?? personalId ?? baseId)!;

const selectNamed = (client: PoolClient, fileId: string) =>
  selectFile(client, fileId, [
    "projectId",
    "teamspaceId",
    "personalId",
    "baseId",
    "name",
  ]) as Promise<Named | null>;
