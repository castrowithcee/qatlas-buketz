import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  copyContents,
  CopyError,
  discardCopies,
  type CopySource,
  type FileCopy,
} from "@/lib/files";
import { errorFields, log } from "@/lib/log";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";

export type FilesRefusal = {
  status:
    /** More than COPY_MAX_FILES or COPY_MAX_BYTES. */
    | "too_much_to_copy"
    /** The storage failed. */
    | "copy_failed";
};

export const isTooMuch = (sources: CopySource[]) =>
  sources.length > COPY_MAX_FILES ||
  sources.reduce((sum, { size }) => sum + size, 0) > COPY_MAX_BYTES;

/**
 * Copies of the contents of all these files, or of none. place: in which they are pending, or its workspace while it is
 * still to be made.
 * Whoever calls it passes them on to discardCopies in the end.
 */
export async function copyAll(
  actor: Actor,
  place: string | { workspaceId: string },
  groups: { sources: CopySource[]; of?: "template" }[],
): Promise<{ status: "copied"; copies: FileCopy[][] } | FilesRefusal> {
  if (isTooMuch(groups.flatMap(({ sources }) => sources))) {
    return { status: "too_much_to_copy" };
  }
  const copies: FileCopy[][] = [];
  let isDone = false;
  try {
    for (const { sources, of } of groups) {
      const ids = sources.map(({ id }) => id);
      copies.push(await copyContents(actor, place, ids, { of }));
    }
    isDone = true;
    return { status: "copied", copies };
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    log("error", "files of a template not copied", errorFields(error.cause));
    return { status: "copy_failed" };
  } finally {
    if (!isDone) await discardCopies(actor, copies.flat());
  }
}

/** Makes the copies files of the template, or files of the template files of the place. Throws like releaseCopies. */
export async function releaseTemplateCopies(
  client: PoolClient,
  copies: FileCopy[],
  to: { templateId: string } | { placeId: string },
): Promise<void> {
  for (const { id, source, version, sha256, storageKey } of copies) {
    await client.query(
      "SELECT app.copy_template_file($1, $2, $3, $4, $5, $6, $7)",
      [
        ...[source, version, id],
        "templateId" in to ? to.templateId : null,
        "placeId" in to ? to.placeId : null,
        ...[storageKey, sha256],
      ],
    );
  }
}
