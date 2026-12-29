import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { EXTERNAL_SQL } from "@/lib/places";
import {
  pageOf,
  selectChannel,
  UUID,
  withChannel,
  type ChatCursor,
} from "./shared";

/**
 * Who is in a channel. The changes are recorded by triggers, because memberships also end with the
 * one in the workspace. Triggers also give a private channel its next manager when the last one
 * leaves, and put it into the trash when nobody is left. The channel of a place has no members: its
 * list is empty, and every change here is refused.
 */

/** Who is in the channel follows from the place alone. */
type OfPlace = { status: "of_place" };

export type ChatChannelMember = {
  userId: string;
  name: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
  manages: boolean;
};

export type ChatChannelMemberPage = {
  items: ChatChannelMember[];
  /** Where the next page starts; null on the last page. */
  next: ChatCursor | null;
};

/** The members of a channel, sorted by lower(name), account. Null when it does not exist for the actor. */
export function listChatChannelMembers(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  input: { limit: number; after: ChatCursor | null },
): Promise<ChatChannelMemberPage | null> {
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    if (!(await selectChannel(client, workspaceId, channelId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{
      id: string;
      name: string;
      sortName: string;
      external: boolean;
      manages: boolean;
    }>(
      `SELECT u.id, u.name, lower(u.name) AS "sortName", ${EXTERNAL_SQL} AS external, m.manages
         FROM chat_channel_member m
         JOIN workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id = m.user_id
         JOIN auth_user u ON u.id = m.user_id
        WHERE m.channel_id = $1
          AND ($2::text IS NULL OR (lower(u.name), u.id) > ($2::text, $3::uuid))
        ORDER BY lower(u.name), u.id
        LIMIT $4`,
      [
        channelId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const { items, next } = pageOf(rows, input.limit);
    return {
      items: items.map(({ id, ...member }) => ({ userId: id, ...member })),
      next,
    };
  });
}

export type JoinChatChannelResult =
  | { status: "joined" }
  | { status: "not_found" | "already_member" | "archived" }
  | OfPlace;

/** Joins an open channel, which is the only kind that the actor sees without being in it. */
export function joinChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
): Promise<JoinChatChannelResult> {
  return withChannel<JoinChatChannelResult>(
    actor,
    workspaceId,
    channelId,
    async (client, channel) => {
      if (channel.place) return { status: "of_place" };
      if (channel.joined) return { status: "already_member" };
      if (channel.archived) return { status: "archived" };
      await client.query(
        "INSERT INTO chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ($1, $2, $3, false)",
        [channelId, workspaceId, actor.accountId],
      );
      return { status: "joined" };
    },
  );
}

export type EndChatMembershipResult =
  | { status: "ended" }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "unknown_member"
        /** Everybody but the guests stays in the general channel. */
        | "general";
    }
  | OfPlace;

/** Leaves a channel. A private one that nobody is left in goes into the trash, where the actor finds it. */
export const leaveChatChannel = (
  actor: Actor,
  workspaceId: string,
  channelId: string,
): Promise<EndChatMembershipResult> =>
  removeFromChatChannel(actor, workspaceId, channelId, actor.accountId);

/** Removes somebody from a channel that the actor manages. Oneself anybody removes. */
export function removeFromChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  userId: string,
): Promise<EndChatMembershipResult> {
  return withChannel<EndChatMembershipResult>(
    actor,
    workspaceId,
    channelId,
    async (client, channel) => {
      if (channel.place) return { status: "of_place" };
      if (!channel.canManage && userId !== actor.accountId) {
        return { status: "forbidden" };
      }
      if (channel.general) return { status: "general" };
      if (!UUID.test(userId)) return { status: "unknown_member" };
      const { rowCount } = await client.query(
        "DELETE FROM chat_channel_member WHERE channel_id = $1 AND user_id = $2",
        [channelId, userId],
      );
      return { status: rowCount === 0 ? "unknown_member" : "ended" };
    },
  );
}

export type InviteToChatChannelResult =
  | { status: "invited" }
  | {
      status:
        | "not_found"
        /** Into a private channel only its managers invite, into an open one everybody in it but guests. */
        | "forbidden"
        | "general"
        | "archived"
        | "not_workspace_member"
        | "already_member";
    }
  | OfPlace;

/** Puts another member of the workspace into a channel, also a guest. */
export function inviteToChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  userId: string,
): Promise<InviteToChatChannelResult> {
  return withChannel<InviteToChatChannelResult>(
    actor,
    workspaceId,
    channelId,
    async (client, channel) => {
      if (channel.place) return { status: "of_place" };
      const { rows } = await client.query<{ full: boolean }>(
        "SELECT app.is_full_member($1, $2) AS full",
        [workspaceId, actor.accountId],
      );
      const may =
        channel.kind === "private"
          ? channel.canManage
          : channel.joined && rows[0]!.full;
      if (!may) return { status: "forbidden" };
      if (channel.general) return { status: "general" };
      if (channel.archived) return { status: "archived" };
      if (!UUID.test(userId)) return { status: "not_workspace_member" };
      const found = await client.query<{ joined: boolean }>(
        `SELECT m.user_id IS NOT NULL AS joined
           FROM workspace_member wm
           LEFT JOIN chat_channel_member m ON m.channel_id = $3 AND m.user_id = wm.user_id
          WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND NOT app.is_agent_account(wm.user_id)`,
        [workspaceId, userId, channelId],
      );
      if (!found.rows[0]) return { status: "not_workspace_member" };
      if (found.rows[0].joined) return { status: "already_member" };
      await client.query(
        "INSERT INTO chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ($1, $2, $3, true)",
        [channelId, workspaceId, userId],
      );
      return { status: "invited" };
    },
  );
}

export type ChatChannelCandidate = {
  id: string;
  name: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
};

/**
 * Members of the workspace by a part of their name who are not in the channel, for whoever may
 * invite them, without locked and deleted accounts. Never for a guest, also one who manages the
 * channel: it does not learn of the others.
 */
export function findChatChannelCandidates(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  input: { search: string; limit: number },
): Promise<
  | { status: "ok"; candidates: ChatChannelCandidate[] }
  | { status: "not_found" | "forbidden" }
  | OfPlace
> {
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount(actor, async (client) => {
    const channel = await selectChannel(client, workspaceId, channelId);
    if (!channel) return { status: "not_found" as const };
    if (channel.place) return { status: "of_place" as const };
    const { rows } = await client.query<{ full: boolean }>(
      "SELECT app.is_full_member($1, $2) AS full",
      [workspaceId, actor.accountId],
    );
    const may = channel.kind === "private" ? channel.canManage : channel.joined;
    if (!may || !rows[0]!.full) return { status: "forbidden" as const };
    const found = await client.query<ChatChannelCandidate>(
      `SELECT u.id, u.name, ${EXTERNAL_SQL} AS external
         FROM workspace_member wm
         JOIN auth_user u ON u.id = wm.user_id AND u.locked_at IS NULL
        WHERE wm.workspace_id = $1 AND NOT u.is_agent AND strpos(lower(u.name), lower($3)) > 0
          AND NOT EXISTS (SELECT 1 FROM chat_channel_member m
                           WHERE m.channel_id = $2 AND m.user_id = u.id)
        ORDER BY lower(u.name), u.id
        LIMIT $4`,
      [workspaceId, channelId, input.search, input.limit],
    );
    return { status: "ok" as const, candidates: found.rows };
  });
}

export type ChangeChatManagerResult =
  | { status: "changed" }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "unknown_member"
        /** Nobody else who can sign in would manage the private channel. */
        | "last_manager";
    }
  | OfPlace;

/** Lets a member manage the channel, or no longer, also the actor itself. For whoever manages it. */
export function changeChatManager(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  userId: string,
  manages: boolean,
): Promise<ChangeChatManagerResult> {
  return withChannel<ChangeChatManagerResult>(
    actor,
    workspaceId,
    channelId,
    async (client, channel) => {
      if (channel.place) return { status: "of_place" };
      if (!channel.canManage) return { status: "forbidden" };
      if (!UUID.test(userId)) return { status: "unknown_member" };
      const { rowCount } = await client.query(
        "UPDATE chat_channel_member SET manages = $3 WHERE channel_id = $1 AND user_id = $2",
        [channelId, userId, manages],
      );
      return { status: rowCount === 0 ? "unknown_member" : "changed" };
    },
  ).catch((error: unknown) => {
    if (
      (error as { constraint?: string }).constraint ===
      "chat_channel_keeps_manager"
    ) {
      return { status: "last_manager" as const };
    }
    throw error;
  });
}
