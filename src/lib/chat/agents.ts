import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { searchWords } from "@/lib/people";
import { matchSql, NO_MATCH } from "@/lib/people/match";
import { selectConversation, type OpenChatConversationResult } from "./direct";
import { areIds, mayExist } from "./shared";

/**
 * Conversations between a person and an agent, one of its own or of the workspace. They are in the list of the direct
 * ones and work like them, but the other side is an agent with its token: no other agent of the person reads there. The
 * agents of other people are found by nobody and answer like none.
 */

export type ChatAgentChoice = {
  id: string;
  name: string;
  /** It belongs to the workspace and not to the actor. Whoever knows one of its tokens can read what is written to it. */
  workspaceAgent: boolean;
  /**
   * It has called a moment ago or waits for messages, and counts as running until then, null when it does not. Calls again
   * move that on, and the streams of those who see the agent tell of it, see sync/chat.ts.
   */
  runningUntil: string | null;
};
export type WritableChatAgent = ChatAgentChoice & {
  /** Whether it has a valid token that reads the chat of the workspace. Without one it can be written to as well. */
  reachable: boolean;
};

const FOUND = (from: string, words: string, limit: string) =>
  `FROM ${from} a CROSS JOIN ${matchSql(words, "a.name", "NULL::text")} f
    WHERE f.rank IS DISTINCT FROM ${NO_MATCH}
    ORDER BY f.rank, lower(a.name), a.agent_id LIMIT ${limit}`;

type Search = { text?: string; limit: number };

/** The agents that the actor can write to, the best match first or by name. Null without the workspace. */
export function findWritableChatAgents(
  actor: Actor,
  workspaceId: string,
  { text = "", limit }: Search,
): Promise<WritableChatAgent[] | null> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return null;
    const { rows } = await client.query<WritableChatAgent>(
      `SELECT a.agent_id AS id, a.name, a.of_workspace AS "workspaceAgent", a.reachable,
              a.running_until AS "runningUntil"
       ${FOUND("app.agents_to_write_to($1)", "$2", "$3")}`,
      [workspaceId, searchWords(text), limit],
    );
    return rows;
  });
}

/** The agents that the actor can mention in a channel, in the same order. For a channel that it reads. */
export function findMentionableChatAgents(
  actor: Actor,
  channelId: string,
  { text = "", limit }: Search,
): Promise<ChatAgentChoice[]> {
  if (!mayExist(actor, channelId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ChatAgentChoice>(
      `SELECT a.agent_id AS id, a.name, a.of_workspace AS "workspaceAgent", a.running_until AS "runningUntil"
       ${FOUND("app.mentionable_agents_in_chat($1)", "$2", "$3")}`,
      [channelId, searchWords(text), limit],
    );
    return rows;
  });
}

export type RunningChatAgent = { agentId: string; runningUntil: string };

/** Of these agents those that run and that the actor can see in the chat of the workspace, for its streams. */
export function listRunningChatAgents(
  actor: Actor,
  workspaceId: string,
  agentIds: string[],
): Promise<RunningChatAgent[]> {
  if (!mayExist(actor, workspaceId, ...agentIds)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<RunningChatAgent>(
      `SELECT r.agent_id AS "agentId", r.running_until AS "runningUntil"
         FROM app.running_chat_agents($1, $2) r`,
      [workspaceId, agentIds],
    );
    return rows;
  });
}

/**
 * The conversation of the actor with an agent, a new one when there is none, see openChatConversation. An agent names
 * itself: it only begins one with its person or whoever looks after it, and otherwise answers where it was written to.
 */
export function openAgentConversation(
  actor: Actor,
  workspaceId: string,
  agentId: string,
): Promise<OpenChatConversationResult> {
  if (!areIds(workspaceId, agentId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<OpenChatConversationResult>(
    actor,
    async (client) => {
      const { rows } = await client.query<{ id: string | null }>(
        "SELECT app.open_agent_chat($1, $2) AS id",
        [workspaceId, agentId],
      );
      const id = rows[0]!.id;
      return id === null
        ? { status: "not_found" }
        : {
            status: "opened",
            conversation: await selectConversation(client, workspaceId, id),
          };
    },
  );
}
