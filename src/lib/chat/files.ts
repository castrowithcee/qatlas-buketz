import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { isScanEnabled } from "@/lib/clamav";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import {
  areCurrent,
  copyContents,
  CopyError,
  recordCopies,
  releaseCopies,
  selectCopyable,
  type FileCopy,
} from "@/lib/files/copy";
import type { CopyFilesRefusal } from "@/lib/files/copy-items";
import { lockFolderTree, selectFoldersAbove } from "@/lib/files/folders";
import { withChatFiles } from "@/lib/files/in-chat";
import { INLINE_CONTENT_TYPES, normalizeFileName } from "@/lib/files/rules";
import {
  scanSoon,
  type PendingContent,
  type ReceivedContent,
} from "@/lib/files/upload";
import { errorFields, log } from "@/lib/log";
import { COPY_MAX_BYTES } from "@/lib/pages/rules";
import { checkTarget, lockPlaces } from "@/lib/places/target";
import { createStorageKey } from "@/lib/storage";
import { mayExist, UUID, type ChatFile, type Closed } from "./shared";

/**
 * Files for the messages of a channel. One is uploaded first, like every other file and with the same limits and scan
 * (src/lib/files/upload.ts), and then named by the message or reply that is sent. Until then only whoever uploaded it
 * knows of it, and the cleanup takes it away after a day. From then on whoever reads the message reads the file, at the
 * addresses of every file. It goes with its message. Only a copy in a project or teamspace stays.
 *
 * In the channel of a project or teamspace sending makes it a file of that place, in its folder "Chat", for whoever sees the
 * place. It stays there when the message is deleted.
 */

/** Only the server knows it, it must not reach a client. */
export type PendingChatFile = PendingContent & { name: string };

/** Registers a pending upload if the actor may write in the channel. size as far as it is known already. */
export function beginChatFile(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  { name, size }: { name: string; size: number | null },
): Promise<
  | { status: "begun"; upload: PendingChatFile }
  | { status: "invalid_file_name" }
  | Closed
> {
  if (!mayExist(actor, workspaceId, channelId)) {
    return Promise.resolve({ status: "not_found" });
  }
  const normalized = normalizeFileName(name);
  if (normalized === null) {
    return Promise.resolve({ status: "invalid_file_name" });
  }
  return withActingAccount(actor, async (client) => {
    const storageKey = createStorageKey();
    const { rows } = await client.query<{ state: Closed["status"] | "open" }>(
      `SELECT app.begin_chat_file(id, $3, $4) AS state FROM chat_channel
        WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [workspaceId, channelId, storageKey, size],
    );
    const state = rows[0]?.state ?? "not_found";
    return state === "open"
      ? {
          status: "begun" as const,
          upload: { storageKey, name: normalized },
        }
      : { status: state };
  });
}

/** Turns the pending upload into a file of the channel, whose scan is pending then. The right to write is checked again. */
export function releaseChatFile(
  actor: Actor,
  { storageKey, name }: PendingChatFile,
  { contentType, size, sha256 }: ReceivedContent,
): Promise<{ status: "released"; file: ChatFile } | Closed> {
  return withActingAccount(actor, async (client) => {
    const id = randomUUID();
    const { rows } = await client.query<{ state: Closed["status"] | "open" }>(
      "SELECT app.add_chat_file($1, $2, $3, $4, $5, $6) AS state",
      [id, storageKey, name, contentType, size, sha256],
    );
    const { state } = rows[0]!;
    if (state !== "open") return { status: state };
    await scanSoon(client, { fileId: id, version: 1 });
    const isPending = isScanEnabled();
    return {
      status: "released" as const,
      file: {
        ...{ id, name, contentType, size },
        scanStatus: isPending ? "pending" : "unscanned",
        hasPreview: !isPending && INLINE_CONTENT_TYPES.has(contentType),
      },
    };
  });
}

/** Whether a new message in the channel can take these files. It stays so while the channel is held. */
export async function mayAttachChatFiles(
  client: PoolClient,
  channelId: string,
  fileIds: string[],
): Promise<boolean> {
  const { rows } = await client.query<{ allowed: boolean }>(
    "SELECT app.may_attach_chat_files($1, $2::uuid[]) AS allowed",
    [channelId, fileIds],
  );
  return rows[0]!.allowed;
}

/** For attachChatFiles, before the channel is held. */
export async function holdPlaceOfChat(
  client: PoolClient,
  channelId: string,
): Promise<void> {
  await client.query("SELECT app.hold_place_of_chat($1)", [channelId]);
}

/** Part of the transaction that writes the message, as the last thing there. */
export async function attachChatFiles(
  client: PoolClient,
  messageId: string,
  fileIds: string[],
): Promise<void> {
  await client.query("SELECT app.attach_chat_files($1, $2::uuid[])", [
    messageId,
    fileIds,
  ]);
}

export type ChatFileTarget = {
  kind: "project" | "teamspace";
  id: string;
  /** Null for the top of the place. */
  folderId: string | null;
};
type CopyRequest = {
  workspaceId: string;
  channelId: string;
  fileId: string;
  target: ChatFileTarget;
};

/** Whether the file can be copied into the place, or why not. */
async function checkCopy(
  client: PoolClient,
  { workspaceId, channelId, fileId, target }: CopyRequest,
): Promise<{ status: "ok" } | CopyFilesRefusal> {
  const sources = await withChatFiles(client, async () => {
    const found = await client.query(
      "SELECT 1 FROM file WHERE id = $1 AND channel_id = $2 AND workspace_id = $3",
      [fileId, channelId, workspaceId],
    );
    return found.rows.length > 0 ? selectCopyable(client, [fileId]) : null;
  });
  if (!sources) return { status: "not_found" };
  const place = await checkTarget(client, workspaceId, target, []);
  if (place.status !== "ok") return place;
  if (place.archived) return { status: "archived" };
  if (target.folderId !== null) {
    const [folder] = await selectFoldersAbove(client, target.folderId);
    if (folder?.placeId !== target.id.toLowerCase()) {
      return { status: "unknown_folder" };
    }
  }
  if (!sources[0]) return { status: "not_released" };
  if (sources[0].size > COPY_MAX_BYTES) return { status: "too_much_to_copy" };
  return { status: "ok" };
}

export type PreparedChatFileCopy = {
  status: "prepared";
  request: CopyRequest;
  copies: FileCopy[];
};

/**
 * Copies the content of a file that the actor reads in the channel, in front of copyChatFile. Whoever calls it passes the
 * copies on to discardCopies in the end.
 */
export async function prepareChatFileCopy(
  actor: Actor,
  request: CopyRequest,
): Promise<PreparedChatFileCopy | CopyFilesRefusal> {
  const { workspaceId, channelId, fileId, target } = request;
  if (!mayExist(actor, workspaceId, channelId, fileId)) {
    return { status: "not_found" };
  }
  if (!UUID.test(target.id)) return { status: "place_not_found" };
  if (target.folderId !== null && !UUID.test(target.folderId)) {
    return { status: "unknown_folder" };
  }
  const checked = await withActingAccount(actor, (client) =>
    checkCopy(client, request),
  );
  if (checked.status !== "ok") return checked;
  try {
    const copies = await copyContents(actor, target.id, [fileId], {
      inChat: true,
    });
    return { status: "prepared", request, copies };
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    log("error", "file of the chat not copied", errorFields(error.cause));
    return { status: "copy_failed" };
  }
}

/**
 * Makes the copy a file of the project or teamspace, where the actor may edit. From then on it has nothing to do with the
 * message. fileId: that of the copy.
 */
export function copyChatFile(
  actor: Actor,
  { request, copies }: PreparedChatFileCopy,
): Promise<{ status: "copied"; fileId: string } | CopyFilesRefusal> {
  const { workspaceId, target } = request;
  return withSharedTransaction(actor, async (client) => {
    await lockFolderTree(client, workspaceId);
    await lockPlaces(client, [target.id]);
    // Holds off the archiving. The answer comes with the check.
    await client.query("SELECT app.place_takes_files($1)", [target.id]);
    const checked = await checkCopy(client, request);
    if (checked.status !== "ok") return checked;
    const isCurrent = await withChatFiles(client, () =>
      areCurrent(client, copies),
    );
    if (copies.length !== 1 || !isCurrent) return { status: "elsewhere" };
    const fileId = copies[0]!.id;
    await releaseCopies(client, copies, target.id);
    if (target.folderId !== null) {
      await client.query("SELECT app.return_files($1::uuid[], $2::uuid[])", [
        [fileId],
        [target.folderId],
      ]);
    }
    await recordCopies(client, [fileId]);
    return { status: "copied" as const, fileId };
  });
}
