import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  normalizeChatChannelDescription,
  normalizeChatChannelName,
  type ChatChannelArchiveFilter,
  type ChatChannelKind,
} from "./rules";
import {
  ARCHIVED,
  CHANNEL_COLUMNS,
  CHANNEL_TABLES,
  pageOf,
  recordChannel,
  selectChannel,
  UUID,
  versionConflict,
  withChannel,
  type ChatChannel,
  type ChatCursor,
} from "./shared";

export type ChatChannelPage = {
  items: ChatChannel[];
  /** Where the next page starts; null on the last page. */
  next: ChatCursor | null;
};

/**
 * The channels that the actor may read, sorted by lower(name), id. Null when the workspace does not
 * exist for the actor. Nothing in it tells that there are others. The channel of a place is among them
 * once somebody has written in it, unless the actor has hidden it. Direct conversations have a list of
 * their own, see listChatConversations.
 */
export function listChatChannels(
  actor: Actor,
  workspaceId: string,
  input: {
    limit: number;
    after: ChatCursor | null;
    /** Only those the actor is in, or only the others. */
    joined?: boolean;
    archive?: ChatChannelArchiveFilter;
    /** Instead only those that the actor has hidden. */
    hidden?: boolean;
  },
): Promise<ChatChannelPage | null> {
  if (actor.tokenId !== undefined || !UUID.test(workspaceId)) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<ChatChannel & { sortName: string }>(
      `SELECT ${CHANNEL_COLUMNS}, lower(c.name) AS "sortName"
         FROM ${CHANNEL_TABLES}
        WHERE c.workspace_id = $1 AND c.deleted_at IS NULL AND c.kind <> 'direct'
          AND ($2::text IS NULL OR (lower(c.name), c.id) > ($2::text, $3::uuid))
          AND ($4::boolean IS NULL OR (o.user_id IS NOT NULL) = $4::boolean)
          AND ($5::boolean IS NULL OR (${ARCHIVED}) = $5::boolean)
          AND CASE WHEN $7::boolean THEN o.hidden
                   ELSE c.place_id IS NULL OR (h.last_position > 0 AND NOT o.hidden) END
        ORDER BY lower(c.name), c.id
        LIMIT $6`,
      [
        workspaceId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.joined ?? null,
        (input.archive ?? "all") === "all"
          ? null
          : input.archive === "archived",
        input.limit + 1,
        input.hidden ?? false,
      ],
    );
    return pageOf(rows, input.limit);
  });
}

/** One channel; null when it does not exist for the actor. */
export function getChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
): Promise<ChatChannel | null> {
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, (client) =>
    selectChannel(client, workspaceId, channelId),
  );
}

export type CreateChatChannelResult =
  | { status: "created"; channel: ChatChannel }
  | {
      status:
        | "not_found"
        /** A guest. */
        | "forbidden"
        | "invalid_name"
        | "invalid_description";
    };

/** Creates a channel that the actor is in and manages. For everybody in the workspace but its guests. */
export async function createChatChannel(
  actor: Actor,
  workspaceId: string,
  input: { name: string; description?: string; kind: ChatChannelKind },
): Promise<CreateChatChannelResult> {
  if (actor.tokenId !== undefined || !UUID.test(workspaceId)) {
    return { status: "not_found" };
  }
  const name = normalizeChatChannelName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeChatChannelDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  const id = randomUUID();
  return withActingAccount<CreateChatChannelResult>(actor, async (client) => {
    const { rows } = await client.query<{ member: boolean; full: boolean }>(
      "SELECT app.is_workspace_member($1) AS member, app.is_full_member($1, app.acting_account()) AS full",
      [workspaceId],
    );
    if (!rows[0]!.member) return { status: "not_found" };
    if (!rows[0]!.full) return { status: "forbidden" };
    await client.query(
      `INSERT INTO chat_channel (id, workspace_id, kind, name, description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, workspaceId, input.kind, name, description, actor.accountId],
    );
    const channel = (await selectChannel(client, workspaceId, id))!;
    await recordChannel(client, channel);
    return { status: "created", channel };
  });
}

export type ChatChannelChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
  archived?: boolean;
};

export type ChangeChatChannelResult =
  | { status: "changed"; channel: ChatChannel }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        | "invalid_description"
        /** The one that everybody is in is never archived. */
        | "general"
        /** It is archived with its place. */
        | "of_place"
        /** Nothing about a direct conversation can be changed. */
        | "direct";
    }
  | VersionConflict;

/**
 * Renames, describes, archives or brings back from the archive. For whoever manages the channel. An
 * archived one stays readable, but nobody writes, joins or is invited.
 */
export async function changeChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  change: ChatChannelChange,
): Promise<ChangeChatChannelResult> {
  const name =
    change.name === undefined
      ? undefined
      : normalizeChatChannelName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeChatChannelDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  return withChannel<ChangeChatChannelResult>(
    actor,
    workspaceId,
    channelId,
    async (client, before) => {
      if (before.person) return { status: "direct" };
      if (!before.canManage) return { status: "forbidden" };
      if (before.general && change.archived) return { status: "general" };
      if (before.place && change.archived !== undefined) {
        return { status: "of_place" };
      }
      const conflict = versionConflict(before, change.version);
      if (conflict) return conflict;
      await client.query(
        `UPDATE chat_channel
            SET name = COALESCE($2::text, name), description = COALESCE($3::text, description),
                archived_at = CASE WHEN $4::boolean IS NULL THEN archived_at
                                   WHEN $4::boolean THEN COALESCE(archived_at, now()) END
          WHERE id = $1`,
        [channelId, name ?? null, description ?? null, change.archived ?? null],
      );
      const channel = (await selectChannel(client, workspaceId, channelId))!;
      await recordChannel(client, channel);
      return { status: "changed", channel };
    },
  );
}
