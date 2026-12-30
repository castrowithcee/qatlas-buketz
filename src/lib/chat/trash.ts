import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  instant,
  micros,
  restorableUntil,
  type EntryActor,
} from "@/lib/tasks/sql";
import { isConversationKind, type ChatChannelKind } from "./rules";
import {
  lockChannel,
  lostAccess,
  personActor,
  recordChannel,
  selectChannel,
  UUID,
  versionConflict,
  withChannel,
  type ChatChannel,
} from "./shared";

/**
 * The trash for channels. The database hides a deleted one from everybody and everything, only the
 * operations here reach it, and only for whoever managed it, of an open one also for whoever may
 * manage the settings of the workspace, and for the last one who left a private one. When the time
 * its workspace keeps the trash is over (app.trash_until), the worker deletes it for good, see
 * purge.ts.
 */

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.chat_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type TrashedChatChannel = {
  id: string;
  kind: ChatChannelKind;
  name: string;
  deletedAt: string;
  /** Always a person: who deleted it, or with whom the last member went. */
  deletedBy: EntryActor;
  /** Null while nothing ends it. */
  restorableUntil: string | null;
  /** Needed to restore it. */
  version: number;
};
const COLUMNS = `c.id, c.kind, c.name, ${instant("c.deleted_at")} AS "deletedAt",
  ${personActor("c.deleted_by")} AS "deletedBy",
  ${restorableUntil("c.workspace_id", "c.deleted_at")} AS "restorableUntil", c.version`;

/** The time of the deletion in microseconds and the id of the last channel of a page. */
export type ChatTrashCursor = { key: string; id: string };

/** The deleted channels that the actor may restore, the last deleted one first. Null without the workspace. */
export function listTrashedChatChannels(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: ChatTrashCursor | null },
): Promise<{
  items: TrashedChatChannel[];
  next: ChatTrashCursor | null;
} | null> {
  if (actor.tokenId !== undefined || !UUID.test(workspaceId)) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return null;
    const key = micros("c.deleted_at");
    // One extra row tells whether another page follows.
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedChatChannel }>(
        `SELECT ${key}::text AS key, (SELECT row_to_json(f) FROM (SELECT ${COLUMNS}) f) AS json
           FROM chat_channel c
          WHERE c.workspace_id = $1 AND c.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR (${key}, c.id) < ($2::bigint, $3::uuid))
          ORDER BY ${key} DESC, c.id DESC
          LIMIT $4`,
        [
          workspaceId,
          input.after?.key ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const last = rows[input.limit - 1];
    return {
      items: rows.slice(0, input.limit).map(({ json }) => json),
      next:
        rows.length > input.limit && last
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

export type DeleteChatChannelResult =
  | { status: "deleted" }
  | {
      status:
        | "not_found"
        | "forbidden"
        /** The one that everybody is in is never deleted. */
        | "general"
        /** It is deleted with its place, which can also switch it off. */
        | "of_place"
        /** A direct conversation stays as long as one of the two has an account. */
        | "direct";
    }
  | VersionConflict;

/** Puts a channel into the trash. For whoever manages it. */
export function deleteChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  version: number,
): Promise<DeleteChatChannelResult> {
  return withChannel<DeleteChatChannelResult>(
    actor,
    workspaceId,
    channelId,
    async (client, channel) => {
      if (isConversationKind(channel.kind)) return { status: "direct" };
      if (!channel.canManage) return { status: "forbidden" };
      if (channel.general) return { status: "general" };
      if (channel.place) return { status: "of_place" };
      const conflict = versionConflict(channel, version);
      if (conflict) return conflict;
      // Also tells everybody who read it.
      await client.query("SELECT app.trash_chat_channel($1)", [channelId]);
      return { status: "deleted" };
    },
  );
}

export type RestoreChatChannelResult =
  | { status: "restored"; channel: ChatChannel }
  | { status: "not_found" }
  | VersionConflict;

/** Brings a channel back with everybody in it. Whoever left it last is in it again and manages it. */
export function restoreChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  version: number,
): Promise<RestoreChatChannelResult> {
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<RestoreChatChannelResult>(actor, async (client) => {
    await lockChannel(client, channelId);
    const { rows } = await withTrash(client, () =>
      client.query<{ version: number }>(
        "SELECT version FROM chat_channel WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NOT NULL",
        [workspaceId, channelId],
      ),
    );
    if (!rows[0]) return { status: "not_found" };
    const conflict = versionConflict(rows[0], version);
    if (conflict) return conflict;
    await client.query("SELECT app.restore_chat_channel($1)", [channelId]);
    const channel = (await selectChannel(client, workspaceId, channelId))!;
    await recordChannel(client, channel);
    return { status: "restored", channel };
  }).catch((error: unknown) => {
    if (lostAccess(error)) return { status: "not_found" };
    throw error;
  });
}
