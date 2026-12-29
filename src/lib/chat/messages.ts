import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { isComment } from "@/lib/tasks/rules";
import { instant, type EntryActor } from "@/lib/tasks/sql";
import {
  CHANNEL_TABLES,
  personActor,
  READ_COLUMNS,
  selectChannel,
  UUID,
  versionConflict,
  type ChatChannel,
} from "./shared";

/**
 * Messages of a channel. Whoever may read it reads them all, writing takes being in it. Nothing here
 * goes through recordChange: every channel has a sequence of its own, which the database counts and
 * holds until the commit, so writing in one channel waits for nothing else in the workspace, and it
 * costs the same however many are in the channel. The text appears nowhere but in the message, not
 * in a change, an error or a log.
 */

export type ChatMessage = {
  id: string;
  /** Its place in the channel, which it keeps. Counts up from 1 without a gap. */
  position: number;
  /** The number of its last write in the sequence of the channel. Goes up when it is changed or deleted. */
  seq: number;
  /** Always a person. */
  author: EntryActor;
  /** Markdown like a comment, untrusted. Null once the message is deleted. */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  version: number;
};

const MESSAGE_COLUMNS = `m.id, m.position::float8 AS position, m.seq::float8 AS seq,
  ${personActor("m.created_by")} AS author,
  m.body, ${instant("m.created_at")} AS "createdAt", ${instant("m.edited_at")} AS "editedAt",
  ${instant("m.deleted_at")} AS "deletedAt", m.version`;

/** Whether there can be such a channel for the actor at all. */
const mayExist = (actor: Actor, ...ids: string[]) =>
  actor.tokenId === undefined && ids.every((id) => UUID.test(id));

/**
 * Up to limit + 1 messages and the end of the sequence. One statement and thereby one snapshot, so
 * that reading on from that end misses nothing.
 */
async function selectMessages(
  client: PoolClient,
  workspaceId: string,
  channelId: string,
  [condition, order]:
    ["m.position < $3", "position DESC"] | ["m.seq > $3", "seq"],
  from: number,
  limit: number,
): Promise<{ seq: number; messages: ChatMessage[] } | null> {
  const { rows } = await client.query<{ seq: number; messages: ChatMessage[] }>(
    `SELECT h.last_seq::float8 AS seq,
            (SELECT COALESCE(json_agg(row_to_json(e) ORDER BY e.${order}), '[]')
               FROM (SELECT ${MESSAGE_COLUMNS} FROM chat_message m
                      WHERE m.channel_id = $2 AND ${condition}
                      ORDER BY m.${order} LIMIT $4) e) AS messages
       FROM chat_channel c JOIN chat_head h ON h.channel_id = c.id
      WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL`,
    [workspaceId, channelId, from, limit + 1],
  );
  return rows[0] ?? null;
}

export type ChatMessagePage = {
  items: ChatMessage[];
  /** Before which position the next page starts, null on the last one. */
  next: number | null;
  /** The end of the sequence at that moment, for listChatMessageChanges. */
  seq: number;
};

/**
 * The messages of a channel, the last one first, deleted ones included. `before` is a position.
 * Null when the channel does not exist for the actor.
 */
export function listChatMessages(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  { limit, before }: { limit: number; before: number | null },
): Promise<ChatMessagePage | null> {
  if (!mayExist(actor, workspaceId, channelId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const found = await selectMessages(
      client,
      workspaceId,
      channelId,
      ["m.position < $3", "position DESC"],
      before ?? Number.MAX_SAFE_INTEGER,
      limit,
    );
    if (!found) return null;
    const items = found.messages.slice(0, limit);
    return {
      items,
      next: found.messages.length > limit ? items.at(-1)!.position : null,
      seq: found.seq,
    };
  });
}

export type ChatMessageChanges =
  | {
      status: "ok";
      /** In the order of their last write. */
      items: ChatMessage[];
      /** Everything up to here is delivered. */
      seq: number;
      hasMore: boolean;
    }
  | { status: "not_found" }
  /** The position is not one of this sequence, as after a backup was restored. */
  | { status: "expired" };

/**
 * What was written, changed or deleted in a channel after a position of its sequence, or only the
 * current position without one. Each message comes once, as it is now.
 */
export function listChatMessageChanges(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  { after, limit }: { after: number | null; limit: number },
): Promise<ChatMessageChanges> {
  if (!mayExist(actor, workspaceId, channelId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<ChatMessageChanges>(actor, async (client) => {
    const found = await selectMessages(
      client,
      workspaceId,
      channelId,
      ["m.seq > $3", "seq"],
      after ?? Number.MAX_SAFE_INTEGER,
      limit,
    );
    if (!found) return { status: "not_found" };
    if (after !== null && after > found.seq) return { status: "expired" };
    const items = found.messages.slice(0, limit);
    const hasMore = found.messages.length > limit;
    return {
      status: "ok",
      items,
      seq: hasMore ? items.at(-1)!.seq : found.seq,
      hasMore,
    };
  });
}

export type ChatHead = {
  channelId: string;
  /** Where the sequence of the channel ends. */
  seq: number;
  /** How far the actor has read, null when it is not in the channel. */
  readPosition: number | null;
};

/** Every channel that the actor may read. */
export function listChatHeads(
  actor: Actor,
  workspaceId: string,
): Promise<ChatHead[]> {
  if (!mayExist(actor, workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ChatHead>(
      `SELECT h.channel_id AS "channelId", h.last_seq::float8 AS seq, o.read_position::float8 AS "readPosition"
         FROM chat_head h
         LEFT JOIN own_chat_channel o ON o.workspace_id = h.workspace_id AND o.channel_id = h.channel_id
        WHERE h.workspace_id = $1`,
      [workspaceId],
    );
    return rows;
  });
}

/** How far the actor has read in a channel, all of one moment. */
export type ChatReadState = {
  channelId: string;
  readPosition: number;
  /** Of the last message. */
  lastPosition: number;
  unread: number;
  /** See ChatChannel. */
  hidden: boolean;
};

/** Of these channels, those that the actor is in and may read. */
export function listChatReadStates(
  actor: Actor,
  workspaceId: string,
  channelIds: string[],
): Promise<ChatReadState[]> {
  if (!mayExist(actor, workspaceId, ...channelIds)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ChatReadState>(
      `SELECT c.id AS "channelId", ${READ_COLUMNS}, o.hidden FROM ${CHANNEL_TABLES}
        WHERE c.workspace_id = $1 AND c.id = ANY ($2) AND c.deleted_at IS NULL AND o.user_id IS NOT NULL`,
      [workspaceId, channelIds],
    );
    return rows;
  });
}

/** What happened in a channel after a position of its sequence. */
export type ChatNews = {
  channelId: string;
  /** Everything up to here is told. Beyond `after` when anything happened. */
  seq: number;
  after: number;
  /**
   * Each once and as it is now, in the order of their last write. Null in an open channel that the
   * actor is not in: it learns only that something happened.
   */
  messages: ChatMessage[] | null;
  hasMore: boolean;
};

/**
 * How long ago somebody can have got into a channel that a stream has only now learned of: longer
 * than a stream waits until it looks for itself.
 */
const LATELY = "interval '30 seconds'";

/**
 * What is new in some channels, for streams. Those that the actor may not read are left out. Without
 * a position the news begin when the actor got into the channel, or a moment ago when that is longer
 * past.
 */
export function listChatNews(
  actor: Actor,
  workspaceId: string,
  channels: { channelId: string; after: number | null }[],
  limit: number,
): Promise<ChatNews[]> {
  const ids = channels.map(({ channelId }) => channelId);
  if (!mayExist(actor, workspaceId, ...ids)) {
    return Promise.resolve([]);
  }
  return withActingAccount(actor, async (client) => {
    // One statement and thereby one snapshot: whether the actor is in the channel belongs to the
    // text. The number of a message grows with the time of its last write.
    const { rows } = await client.query<{
      channelId: string;
      after: number;
      last: number;
      messages: ChatMessage[] | null;
    }>(
      // Apart from the messages, so that they are found by the number, not by reading the channel.
      `WITH told AS MATERIALIZED (
         SELECT h.channel_id, h.last_seq, o.user_id IS NOT NULL AS joined,
                COALESCE(w.seq,
                  (SELECT m.seq FROM chat_message m
                    WHERE m.channel_id = h.channel_id
                      AND GREATEST(m.created_at, m.edited_at, m.deleted_at)
                          < GREATEST(o.joined_at, now() - ${LATELY})
                    ORDER BY m.seq DESC LIMIT 1), 0) AS seq
           FROM unnest($2::uuid[], $3::bigint[]) w (channel_id, seq)
           JOIN chat_head h ON h.channel_id = w.channel_id AND h.workspace_id = $1
           LEFT JOIN own_chat_channel o ON o.channel_id = h.channel_id)
       SELECT t.channel_id AS "channelId", t.seq::float8 AS after, t.last_seq::float8 AS last,
              CASE WHEN t.joined THEN
                (SELECT COALESCE(json_agg(row_to_json(e) ORDER BY e.seq), '[]')
                   FROM (SELECT ${MESSAGE_COLUMNS} FROM chat_message m
                          WHERE m.channel_id = t.channel_id AND m.seq > t.seq
                          ORDER BY m.seq LIMIT $4) e) END AS messages
         FROM told t`,
      [workspaceId, ids, channels.map(({ after }) => after), limit + 1],
    );
    return rows.map(({ last, messages, ...row }) => {
      const items = messages && messages.slice(0, limit);
      const hasMore = messages !== null && messages.length > limit;
      const seq = hasMore ? items!.at(-1)!.seq : last;
      return { ...row, seq, messages: items, hasMore };
    });
  });
}

async function selectMessage(
  client: PoolClient,
  channelId: string,
  messageId: string,
): Promise<ChatMessage | null> {
  const { rows } = await client.query<ChatMessage>(
    `SELECT ${MESSAGE_COLUMNS} FROM chat_message m WHERE m.channel_id = $1 AND m.id = $2`,
    [channelId, messageId],
  );
  return rows[0] ?? null;
}

/** One message; null when it does not exist for the actor. */
export function getChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<ChatMessage | null> {
  if (!mayExist(actor, workspaceId, channelId, messageId)) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) =>
    (await selectChannel(client, workspaceId, channelId))
      ? selectMessage(client, channelId, messageId)
      : null,
  );
}

/** Why nobody writes in the channel, or not the actor. */
type Closed = {
  status:
    | "not_found"
    /** It may read the channel, but is not in it. */
    | "not_joined"
    /** It sees the place of the channel, but may not comment there. */
    | "read_only"
    | "archived";
};

/**
 * Holds the sequence of the channel until the commit and with it the right to write: whoever
 * archives or deletes the channel or takes the actor out of it waits. Call it before anything else.
 */
async function holdChannel(
  client: PoolClient,
  workspaceId: string,
  channelId: string,
): Promise<Closed["status"] | "open"> {
  const { rows } = await client.query<{ state: Closed["status"] | "open" }>(
    "SELECT app.hold_chat_channel(id) AS state FROM chat_channel WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL",
    [workspaceId, channelId],
  );
  return rows[0]?.state ?? "not_found";
}

export type WriteChatMessageResult =
  | { status: "created"; message: ChatMessage }
  /** The actor has written it here before. As it is now, which may be changed or deleted. */
  | { status: "existing"; message: ChatMessage }
  /** id_taken: some other message has it. Nothing tells which. */
  | { status: "invalid_body" | "id_taken" }
  | Closed;

/** Writes a message under an id that the client has chosen. Writing it again does nothing. */
export async function writeChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  { id, body }: { id: string; body: string },
): Promise<WriteChatMessageResult> {
  if (!mayExist(actor, workspaceId, channelId)) return { status: "not_found" };
  if (!isComment(body)) return { status: "invalid_body" };
  return withActingAccount<WriteChatMessageResult>(actor, async (client) => {
    const state = await holdChannel(client, workspaceId, channelId);
    if (state === "not_found") return { status: state };
    const before = await selectMessage(client, channelId, id);
    if (before?.author.account?.id === actor.accountId) {
      return { status: "existing", message: before };
    }
    if (state !== "open") return { status: state };
    const { rows } = await client.query<{ written: boolean }>(
      "SELECT app.write_chat_message($1, $2, $3) AS written",
      [id, channelId, body],
    );
    if (!rows[0]!.written) return { status: "id_taken" };
    const message = (await selectMessage(client, channelId, id))!;
    return { status: "created", message };
  });
}

export type ChatMessageRefusal =
  | Closed
  | {
      status:
        | "forbidden"
        /** There is nothing left to change. */
        | "already_deleted";
    }
  | VersionConflict;

/** Without a body it deletes. */
async function amendMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  { body, version }: { body: string | null; version: number },
): Promise<{ status: "amended"; message: ChatMessage } | ChatMessageRefusal> {
  if (!mayExist(actor, workspaceId, channelId, messageId)) {
    return { status: "not_found" };
  }
  return withActingAccount<
    { status: "amended"; message: ChatMessage } | ChatMessageRefusal
  >(actor, async (client) => {
    const state = await holdChannel(client, workspaceId, channelId);
    const message =
      state === "not_found"
        ? null
        : await selectMessage(client, channelId, messageId);
    if (!message) return { status: "not_found" };
    if (state !== "open") return { status: state };
    if (message.author.account?.id !== actor.accountId) {
      const { rows } = await client.query<{ manages: boolean }>(
        "SELECT app.manages_chat_channel($1) AS manages",
        [channelId],
      );
      if (body !== null || !rows[0]!.manages) return { status: "forbidden" };
    }
    if (message.deletedAt !== null) return { status: "already_deleted" };
    const conflict = versionConflict(message, version);
    if (conflict) return conflict;
    if (body === message.body) return { status: "amended", message };
    await client.query("SELECT app.change_chat_message($1, $2)", [
      messageId,
      body,
    ]);
    return {
      status: "amended",
      message: (await selectMessage(client, channelId, messageId))!,
    };
  });
}

export type ChangeChatMessageResult =
  | { status: "changed"; message: ChatMessage }
  | { status: "invalid_body" }
  | ChatMessageRefusal;

/** Gives an own message another text. The one before is not kept. */
export async function changeChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  input: { body: string; version: number },
): Promise<ChangeChatMessageResult> {
  if (!isComment(input.body)) return { status: "invalid_body" };
  const result = await amendMessage(
    actor,
    workspaceId,
    channelId,
    messageId,
    input,
  );
  return result.status === "amended"
    ? { status: "changed", message: result.message }
    : result;
}

export type DeleteChatMessageResult =
  { status: "deleted"; message: ChatMessage } | ChatMessageRefusal;

/**
 * Deletes the text for good and leaves an entry without one. For whoever wrote the message and
 * whoever manages the channel.
 */
export async function deleteChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  version: number,
): Promise<DeleteChatMessageResult> {
  const result = await amendMessage(actor, workspaceId, channelId, messageId, {
    body: null,
    version,
  });
  return result.status === "amended"
    ? { status: "deleted", message: result.message }
    : result;
}

export type ReadChatChannelResult =
  | { status: "read"; channel: ChatChannel }
  | { status: "not_found" | "not_joined" };

/**
 * Marks everything up to a position as read, at most up to the end. What was read stays read. Only
 * the actor learns of it, and no change is recorded.
 */
export function readChatChannel(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  position: number,
): Promise<ReadChatChannelResult> {
  if (!mayExist(actor, workspaceId, channelId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<ReadChatChannelResult>(actor, async (client) => {
    const before = await selectChannel(client, workspaceId, channelId);
    if (!before?.joined) {
      return { status: before ? "not_joined" : "not_found" };
    }
    await client.query("SELECT app.read_chat_channel($1, $2)", [
      channelId,
      position,
    ]);
    // Gone when somebody has just taken the actor out of a private one.
    const channel = await selectChannel(client, workspaceId, channelId);
    return channel ? { status: "read", channel } : { status: "not_found" };
  });
}
