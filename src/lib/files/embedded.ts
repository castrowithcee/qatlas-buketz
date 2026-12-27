import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { CopyError } from "./copy";
import {
  discardContents,
  receiveUpload,
  registerContents,
  releaseUpload,
  selectContentPlace,
  type PendingUpload,
  type ReceivedContent,
} from "./upload";

/**
 * Files that arrive inside another content, which names them by their ids before they exist. In the
 * steps of every upload, with the transaction of that content for the last one.
 */

export type EmbeddedFile = { id: string; name: string; content: Uint8Array };

/** Only the server knows it, it must not reach a client. */
export type ReceivedFile = { upload: PendingUpload; content: ReceivedContent };

export const newEmbeddedFile = (
  name: string,
  content: Uint8Array,
): EmbeddedFile => ({ id: randomUUID(), name, content });

/**
 * Puts the contents into the storage for files of the place, in which the actor may edit. None may
 * be larger than maxFileBytes. Whoever calls it passes all of the answer on to releaseFiles or
 * discardFiles. Throws a CopyError when the storage fails.
 */
export async function receiveFiles(
  actor: Actor,
  placeId: string,
  files: EmbeddedFile[],
): Promise<ReceivedFile[]> {
  if (files.length === 0) return [];
  const { place, keys } = await withActingAccount(actor, async (client) => {
    const place = await selectContentPlace(client, placeId);
    const keys = await registerContents(
      client,
      actor,
      place,
      files.map(({ content }) => content.byteLength),
    );
    return { place, keys };
  });
  const { projectId, teamspaceId } = place;
  const received: ReceivedFile[] = [];
  try {
    for (const [i, { id, name, content }] of files.entries()) {
      const at = projectId
        ? { projectId }
        : teamspaceId
          ? { teamspaceId }
          : { personalId: placeId };
      const upload = {
        storageKey: keys[i]!,
        target: { ...at, name },
        newFileId: id,
      };
      const stored = await receiveUpload(
        upload,
        (async function* () {
          yield content;
        })(),
      );
      if (!stored) throw new Error("A content is larger than allowed");
      received.push({ upload, content: stored });
    }
  } catch (error) {
    await discardKeys(actor, keys);
    throw new CopyError(error);
  }
  return received;
}

/**
 * Makes them files of the place, whose virus scan is pending then. For a shared transaction of the
 * actor, which must not be committed when it throws.
 */
export async function releaseFiles(
  actor: Actor,
  files: ReceivedFile[],
): Promise<void> {
  for (const { upload, content } of files) {
    const { status } = await releaseUpload(actor, upload, content);
    if (status !== "released") {
      throw new Error(`An embedded file is not released: ${status}`);
    }
  }
}

/** Takes contents back that became no file, and does nothing for the others. Never throws. */
export const discardFiles = (
  actor: Actor,
  files: ReceivedFile[],
): Promise<void> =>
  discardKeys(
    actor,
    files.map(({ upload }) => upload.storageKey),
  );

/** The same by their storage keys, once nothing writes them any more. */
export async function discardKeys(actor: Actor, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await discardContents(actor, keys);
  } catch (error) {
    log("warn", "embedded files left to the cleanup", errorFields(error));
  }
}
