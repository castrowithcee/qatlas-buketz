import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { identityStatements } from "@/lib/db/acting";
import { CHAT_INBOX_TEXT_LENGTH } from "./rules";
import {
  areIds,
  CHANNEL_NAME,
  MESSAGE_COLUMNS,
  type ChatChannel,
  type ChatMessage,
} from "./shared";

/**
 * What concerns an agent in the chat of a workspace, from all channels in one sequence: what its person writes in their
 * conversation, where it is mentioned, and what people reply in threads that it takes part in. The database puts it there
 * at the end of the write, see app.number_chat_inbox. Whether the token may read it is asked here, each time: what it may
 * not read is left out without a word, and what was changed is as it is now.
 */

export type ChatInboxItem = {
  id: string;
  /** Why it is there. */
  reason: "conversation" | "mention" | "reply";
  channel: Pick<ChatChannel, "id" | "name" | "kind">;
  /** Whether the person who answers for the agent wrote it, and no agent. */
  fromResponsible: boolean;
  text: string;
  /** Whether there is more of the text. */
  cutOff: boolean;
  message: ChatMessage;
};

/** Belongs to an agent and a workspace. */
export type ChatInboxPosition = { agentId: string; seq: number };

export type ChatInbox = {
  status: "ok";
  agentId: string;
  items: ChatInboxItem[];
  /** Everything up to here is told or not for the token. */
  seq: number;
  /** Up to where the agent has confirmed, before this. */
  confirmed: number;
  hasMore: boolean;
};
export type ReadChatInboxResult =
  | ChatInbox
  | {
      status:
        | "not_found"
        /** Entries after the position are gone, or it is not one of this agent. */
        | "expired";
    };

const RESPONSIBLE = `(SELECT CASE WHEN a.workspace_id IS NULL THEN a.user_id ELSE a.responsible_id END
                        FROM agent a WHERE a.id = i.agent_id)`;

/** What came after a position, or without one after the last that the agent has confirmed. For a token alone. */
export async function readChatInbox(
  actor: Actor,
  workspaceId: string,
  { after, limit }: { after: ChatInboxPosition | null; limit: number },
): Promise<ReadChatInboxResult> {
  if (actor.tokenId === undefined || !areIds(workspaceId)) {
    return { status: "not_found" };
  }
  // One statement and thereby one snapshot, so that reading on from the end misses nothing.
  const found = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      allowed: boolean;
      agentId: string;
      last: number;
      confirmed: number;
      removed: number;
      entries: (Pick<ChatInboxItem, "reason" | "channel" | "message"> & {
        seq: number;
        fromResponsible: boolean | null;
      })[];
    }>(
      `WITH box AS MATERIALIZED (
         SELECT s.agent_id, COALESCE(b.last_seq, 0) AS last_seq, COALESCE(b.read_through, 0) AS read_through,
                COALESCE(b.removed_through, 0) AS removed_through
           FROM (SELECT app.acting_agent() AS agent_id) s
           LEFT JOIN chat_inbox b ON b.agent_id = s.agent_id AND b.workspace_id = $1)
       SELECT app.sees_workspace_chat($1) AS allowed, box.agent_id AS "agentId", box.last_seq::float8 AS last,
              box.read_through::float8 AS confirmed, box.removed_through::float8 AS removed,
              (SELECT COALESCE(json_agg(row_to_json(o) ORDER BY o.seq), '[]')
                 FROM (SELECT i.seq::float8 AS seq, w.reason,
                              json_build_object('id', c.id, 'name', ${CHANNEL_NAME}, 'kind', c.kind) AS channel,
                              m.agent_id IS NULL AND m.created_by = ${RESPONSIBLE} AS "fromResponsible",
                              (SELECT row_to_json(q) FROM (SELECT ${MESSAGE_COLUMNS}) q) AS message
                         FROM chat_inbox_entry i
                         JOIN chat_message m ON m.id = i.message_id AND m.deleted_at IS NULL
                         JOIN chat_channel c ON c.id = i.channel_id AND c.deleted_at IS NULL
                        CROSS JOIN LATERAL (
                          SELECT CASE WHEN c.kind = 'agent' THEN 'conversation'
                                      WHEN EXISTS (SELECT 1 FROM chat_mentioned_agent n
                                                    WHERE n.message_id = m.id AND n.agent_id = i.agent_id) THEN 'mention'
                                      WHEN m.agent_id IS NULL AND EXISTS (
                                        SELECT 1 FROM chat_thread_agent n
                                         WHERE n.thread_id = m.thread_id AND n.agent_id = i.agent_id) THEN 'reply' END AS reason) w
                        WHERE i.agent_id = box.agent_id AND i.workspace_id = $1
                          AND i.seq > COALESCE($2::bigint, box.read_through) AND w.reason IS NOT NULL
                        ORDER BY i.seq LIMIT $3) o) AS entries
         FROM box`,
      [workspaceId, after?.seq ?? null, limit + 1],
    );
    return rows[0]!;
  });
  const { allowed, agentId, last, confirmed, removed, entries } = found;
  if (!allowed) return { status: "not_found" };
  // Ahead of the sequence happens after restoring a backup.
  if (
    after !== null &&
    (after.agentId !== agentId || after.seq < removed || after.seq > last)
  ) {
    return { status: "expired" };
  }
  const page = entries.slice(0, limit);
  const hasMore = entries.length > limit;
  return {
    status: "ok",
    agentId,
    items: page.map(({ reason, channel, fromResponsible, message }) => ({
      id: message.id,
      reason,
      channel,
      fromResponsible: fromResponsible === true,
      ...cut(message.body ?? ""),
      message,
    })),
    seq: hasMore ? page.at(-1)!.seq : last,
    confirmed,
    hasMore,
  };
}

/**
 * The agent has dealt with everything up to this position, whichever of its tokens it uses. A token that only reads may do
 * this as well, so it is a transaction of its own that does nothing else.
 */
export async function confirmChatInbox(
  actor: Actor,
  workspaceId: string,
  through: number,
): Promise<void> {
  await withTransaction(async (client) => {
    for (const { text, values } of identityStatements(actor)) {
      await client.query(text, values);
    }
    await client.query("SELECT app.confirm_chat_inbox($1, $2)", [
      workspaceId,
      through,
    ]);
  });
}

function cut(body: string): Pick<ChatInboxItem, "text" | "cutOff"> {
  if (body.length <= CHAT_INBOX_TEXT_LENGTH) {
    return { text: body, cutOff: false };
  }
  // Not through the middle of a character.
  const text = body
    .slice(0, CHAT_INBOX_TEXT_LENGTH)
    .replace(/[\ud800-\udbff]$/, "");
  return { text, cutOff: true };
}

/** For the worker: removes what was told more than 30 days ago. A position from before that is answered as expired. */
export async function deleteOldChatInboxEntries(): Promise<void> {
  await query("SELECT app.delete_old_chat_inbox_entries()");
}
