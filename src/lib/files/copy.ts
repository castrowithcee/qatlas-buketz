import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { getStorage } from "@/lib/storage";
import { recordFileChange } from "@/lib/sync";
import { withChatFiles } from "./in-chat";
import { withTemplateFiles } from "./in-template";
import {
  discardContents,
  registerContents,
  selectContentPlace,
} from "./upload";

/**
 * Copies of files for another place: a new file with the current released version, whose content has
 * a storage key of its own. Like an upload the contents are written in front of the transaction and
 * registered until then, so whatever goes wrong leaves a trace for the cleanup.
 */

export type CopySource = { id: string; version: number; size: number };

/** Only the server knows it, it must not reach a client. */
export type FileCopy = {
  /** Of the new file. */
  id: string;
  source: string;
  version: number;
  sha256: string;
  storageKey: string;
};

/** The storage did not take or give a content. */
export class CopyError extends Error {
  constructor(cause: unknown) {
    super("The contents of the files could not be copied", { cause });
    this.name = "CopyError";
  }
}

const RELEASED = `file f JOIN file_version v ON v.file_id = f.id AND v.number = f.version
  WHERE f.id = ANY ($1::uuid[]) AND f.only_for IS NULL AND v.scan_state IN ('clean', 'unscanned')
  ORDER BY f.id`;

/** Those of the files that the actor sees and that have a released version. */
export async function selectCopyable(
  client: PoolClient,
  fileIds: string[],
): Promise<CopySource[]> {
  if (fileIds.length === 0) return [];
  const { rows } = await client.query<CopySource>(
    `SELECT f.id, v.number AS version, v.size::double precision AS size FROM ${RELEASED}`,
    [fileIds],
  );
  return rows;
}

/**
 * Copies the contents of the current versions for files in the place. Whoever calls it passes the
 * copies on to releaseCopies or discardCopies. Throws a CopyError when the storage fails. of: they are files of the
 * chat or of a template. place: its id, or its workspace while it is still to be made.
 */
export async function copyContents(
  actor: Actor,
  place: string | { workspaceId: string },
  fileIds: string[],
  { of }: { of?: "chat" | "template" } = {},
): Promise<FileCopy[]> {
  if (fileIds.length === 0) return [];
  const begun = await withActingAccount(actor, async (client) => {
    const select = () =>
      client.query<
        Omit<FileCopy, "id" | "storageKey"> & { key: string; size: number }
      >(
        `SELECT f.id AS source, v.number AS version, v.sha256, v.storage_key AS key,
                v.size::double precision AS size FROM ${RELEASED}`,
        [fileIds],
      );
    const { rows } =
      of === "chat"
        ? await withChatFiles(client, select)
        : of === "template"
          ? await withTemplateFiles(client, select)
          : await select();
    const keys = await registerContents(
      client,
      actor,
      await selectContentPlace(client, place),
      rows.map(({ size }) => size),
    );
    return rows.map(({ key, size, ...row }, i) => ({
      from: { key, size },
      copy: { id: randomUUID(), storageKey: keys[i]!, ...row },
    }));
  });
  const copies = begun.map(({ copy }) => copy);
  try {
    const storage = getStorage();
    for (const { from, copy } of begun) {
      const { sha256 } = await storage.write(
        copy.storageKey,
        await storage.read(from.key),
        from.size,
      );
      if (sha256 !== copy.sha256) {
        throw new Error("The stored content is not the one of the version");
      }
    }
  } catch (error) {
    await discardCopies(actor, copies);
    throw new CopyError(error);
  }
  return copies;
}

/** Whether every source still has the version that was copied. */
export async function areCurrent(
  client: PoolClient,
  copies: FileCopy[],
): Promise<boolean> {
  const current = await selectCopyable(
    client,
    copies.map(({ source }) => source),
  );
  const versions = new Map(current.map(({ id, version }) => [id, version]));
  return copies.every(
    ({ source, version }) => versions.get(source) === version,
  );
}

/**
 * Makes the copies files of the place, with the result of the virus scan and the text of their
 * sources. Throws when a source has another version by now.
 */
export async function releaseCopies(
  client: PoolClient,
  copies: FileCopy[],
  placeId: string,
): Promise<void> {
  for (const { id, source, version, sha256, storageKey } of copies) {
    await client.query("SELECT app.copy_file($1, $2, $3, $4, $5, $6)", [
      source,
      version,
      id,
      placeId,
      storageKey,
      sha256,
    ]);
  }
}

/** Call it last, like recordChange. */
export async function recordCopies(
  client: PoolClient,
  fileIds: string[],
): Promise<void> {
  for (const fileId of fileIds) {
    await recordFileChange(client, { fileId, version: 1 });
  }
}

/** Takes contents back that became no file, and does nothing for the others. Never throws. */
export async function discardCopies(
  actor: Actor,
  copies: FileCopy[],
): Promise<void> {
  if (copies.length === 0) return;
  try {
    await discardContents(
      actor,
      copies.map(({ storageKey }) => storageKey),
    );
  } catch (error) {
    log("warn", "copied files left to the cleanup", errorFields(error));
  }
}
