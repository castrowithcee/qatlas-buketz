import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { findPeople, isSearchable, searchWords } from "@/lib/people";
import { groupNamesSql, matchSql, NO_MATCH } from "@/lib/people/match";
import { EXTERNAL_SQL } from "@/lib/places";
import {
  areIds,
  fixedMembers,
  lostAccess,
  pageOf,
  selectChannel,
  UUID,
  withChannel,
  type ChatAgent,
  type ChatCursor,
  type Fixed,
} from "./shared";

/**
 * Who is in a channel. The changes are recorded by triggers, because memberships also end with the
 * one in the workspace. Triggers also give a private channel its next manager when the last one
 * leaves, and put it into the trash when nobody is left. An agent of the workspace is in a channel only by an
 * invitation, also in the general one, never manages one and does not keep one going. The channel of a place and a direct conversation
 * have no members: their list is empty, and every change here is refused.
 */

export type ChatChannelMember = {
  userId: string;
  name: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
  manages: boolean;
  /** Only of an agent of the workspace. */
  agent?: ChatAgent;
};

export type ChatChannelMemberPage = {
  items: ChatChannelMember[];
  /** Where the next page starts; null on the last page. */
  next: ChatCursor | null;
};

/**
 * The members of a channel, sorted by lower(name), account, with a text only those who match it by their name or a group.
 * Null when it does not exist for the actor.
 */
export function listChatChannelMembers(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  input: {
    text?: string;
    limit: number;
    after: ChatCursor | null;
  },
): Promise<ChatChannelMemberPage | null> {
  if (!areIds(workspaceId, channelId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (!(await selectChannel(client, workspaceId, channelId))) return null;
    const { text = "" } = input;
    if (!isSearchable(text)) return { items: [], next: null };
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{
      id: string;
      name: string;
      sortName: string;
      external: boolean;
      manages: boolean;
      agent: ChatAgent | null;
    }>(
      `SELECT u.id, u.name, lower(u.name) AS "sortName", ${EXTERNAL_SQL} AS external, m.manages, a.shown->'agent' AS agent
         FROM chat_channel_member m
         JOIN workspace_member wm ON wm.workspace_id = m.workspace_id AND wm.user_id = m.user_id
         JOIN auth_user u ON u.id = m.user_id
         LEFT JOIN app.agents_in_chat($1) a (id, shown) ON a.id = m.user_id
        CROSS JOIN ${matchSql("$5", "u.name", groupNamesSql("u.id", "m.workspace_id"))} f
        WHERE m.channel_id = $1 AND f.rank IS DISTINCT FROM ${NO_MATCH}
          AND ($2::text IS NULL OR (lower(u.name), u.id) > ($2::text, $3::uuid))
        ORDER BY lower(u.name), u.id
        LIMIT $4`,
      [
        channelId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        searchWords(text),
      ],
    );
    const { items, next } = pageOf(rows, input.limit);
    return {
      items: items.map(({ id, agent, ...member }) => ({
        userId: id,
        ...member,
        ...(agent && { agent }),
      })),
      next,
    };
  });
}

export type JoinChatChannelResult =
  | { status: "joined" }
  | { status: "not_found" | "already_member" | "archived" }
  | Fixed;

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
      const fixed = fixedMembers(channel);
      if (fixed) return fixed;
      if (channel.joined) return { status: "already_member" };
      if (channel.archived) return { status: "archived" };
      await client.query(
        "INSERT INTO chat_channel_member (channel_id, workspace_id, user_id, invited) VALUES ($1, $2, $3, false)",
        [channelId, workspaceId, actor.accountId],
      );
      return { status: "joined" };
    },
  ).catch((error: unknown) => {
    // As it does not see the channel any more.
    if (lostAccess(error)) return { status: "not_found" };
    throw error;
  });
}

export type EndChatMembershipResult =
  | { status: "ended" }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "unknown_member"
        /** Everybody but the guests stays in the general channel. An agent does not. */
        | "general";
    }
  | Fixed;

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
      const fixed = fixedMembers(channel);
      if (fixed) return fixed;
      if (!channel.canManage && userId !== actor.accountId) {
        return { status: "forbidden" };
      }
      if (channel.general && !(await isAgent(client, userId))) {
        return { status: "general" };
      }
      if (!UUID.test(userId)) return { status: "unknown_member" };
      const { rowCount } = await client.query(
        "DELETE FROM chat_channel_member WHERE channel_id = $1 AND user_id = $2",
        [channelId, userId],
      );
      return { status: rowCount === 0 ? "unknown_member" : "ended" };
    },
  );
}

async function isAgent(client: PoolClient, userId: string): Promise<boolean> {
  if (!UUID.test(userId)) return false;
  const { rows } = await client.query<{ agent: boolean }>(
    "SELECT app.is_agent_account($1) AS agent",
    [userId],
  );
  return rows[0]!.agent;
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
  | Fixed;

/** Puts another member of the workspace into a channel, also a guest or an agent of the workspace. */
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
      const fixed = fixedMembers(channel);
      if (fixed) return fixed;
      const { rows } = await client.query<{ full: boolean }>(
        "SELECT app.is_full_member($1, $2) AS full",
        [workspaceId, actor.accountId],
      );
      const may =
        channel.kind === "private"
          ? channel.canManage
          : channel.joined && rows[0]!.full;
      if (!may) return { status: "forbidden" };
      if (channel.general && !(await isAgent(client, userId))) {
        return { status: "general" };
      }
      if (channel.archived) return { status: "archived" };
      if (!UUID.test(userId)) return { status: "not_workspace_member" };
      const found = await client.query<{ joined: boolean }>(
        `SELECT m.user_id IS NOT NULL AS joined
           FROM workspace_member wm
           LEFT JOIN chat_channel_member m ON m.channel_id = $3 AND m.user_id = wm.user_id
          WHERE wm.workspace_id = $1 AND wm.user_id = $2`,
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
  ).catch((error: unknown) => {
    if (!lostAccess(error)) throw error;
    // A policy asks for the rights of the actor, a constraint for the membership of the other account.
    const { constraint } = error as { constraint?: string };
    return { status: constraint ? "not_workspace_member" : "forbidden" };
  });
}

export type ChatChannelCandidate = {
  id: string;
  name: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
  /** Only of an agent of the workspace. */
  agent?: true;
};

/**
 * Members of the workspace who are not in the channel, and after them its agents, up to limit of each, for whoever may invite them, see the scope "chat_channel" in
 * src/lib/people. Never for a guest, also one who manages the channel: it does not learn of the others.
 */
export async function findChatChannelCandidates(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  { search, limit }: { search: string; limit: number },
): Promise<
  | { status: "ok"; candidates: ChatChannelCandidate[] }
  | { status: "not_found" | "forbidden" }
  | Fixed
> {
  const found = await findPeople(
    actor,
    { kind: "chat_channel", workspaceId, channelId },
    { text: search, limit },
  );
  if (found) {
    const agents = await withActingAccount(actor, async (client) => {
      const { rows } = await client.query<{ id: string; name: string }>(
        `SELECT a.id, a.name FROM app.invitable_chat_agents($1) a (id, name)
          CROSS JOIN ${matchSql("$2", "a.name", "NULL::text")} f
          WHERE f.rank IS DISTINCT FROM ${NO_MATCH}
          ORDER BY f.rank, lower(a.name), a.id LIMIT $3`,
        [channelId, searchWords(search), limit],
      );
      return rows;
    });
    return {
      status: "ok",
      candidates: [
        ...found.items.map(({ id, name, external }) => ({
          ...{ id, name, external },
        })),
        ...agents.map((it) => ({
          ...it,
          external: false,
          agent: true as const,
        })),
      ],
    };
  }
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return { status: "not_found" };
  }
  const channel = await withActingAccount(actor, (client) =>
    selectChannel(client, workspaceId, channelId),
  );
  if (!channel) return { status: "not_found" };
  return fixedMembers(channel) ?? { status: "forbidden" };
}

export type ChangeChatManagerResult =
  | { status: "changed" }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "unknown_member"
        /** An agent of the workspace, which manages nothing. */
        | "agent"
        /** Nobody else who can sign in would manage the private channel. */
        | "last_manager";
    }
  | Fixed;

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
      const fixed = fixedMembers(channel);
      if (fixed) return fixed;
      if (!channel.canManage) return { status: "forbidden" };
      if (!UUID.test(userId)) return { status: "unknown_member" };
      if (manages && (await isAgent(client, userId)))
        return { status: "agent" };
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
