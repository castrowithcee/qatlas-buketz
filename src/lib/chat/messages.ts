import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { isComment } from "@/lib/tasks/rules";
import { instant } from "@/lib/tasks/sql";
import { attachChatFiles, holdPlaceOfChat, mayAttachChatFiles } from "./files";
import { readChatText, storeChatLinks } from "./links";
import { CHAT_FILES_MAX, type ChatNotifyLevel } from "./rules";
import {
  CHANNEL_COUNTS,
  CHANNEL_TABLES,
  areIds,
  holdChannel,
  mayExist,
  MESSAGE_COLUMNS,
  READ_COLUMNS,
  selectChannel,
  selectMessage,
  UUID,
  versionConflict,
  type ChatChannel,
  type ChatMessage,
  type Closed,
} from "./shared";

/**
 * Messages of a channel and the replies in their threads, which are messages as well but have no
 * place in the channel. Whoever may read it reads them all, writing takes being in it. Nothing here
 * goes through recordChange: every channel has a sequence of its own, which the database counts and
 * holds until the commit, so writing in one channel waits for nothing else in the workspace, and it
 * costs the same however many are in the channel. The text appears nowhere but in the message, not
 * in a change, an error or a log.
 */

/** Where messages stand: in the channel itself, or as replies in the thread of one of its messages. */
type Place = { channelId: string; threadId: string | null };

/** A page by positions: the last ones before one, or without it of all, or the first ones after one. */
export type ChatMessagePart = { limit: number } & (
  { before: number | null } | { after: number }
);

type Selected = {
  seq: number;
  /** See ChatMessageChanges. */
  expiredBefore: string | null;
  messages: ChatMessage[];
  /** Whether there is something beyond the position on the side that was not asked for. */
  isBeyond: boolean;
};

/**
 * Up to limit + 1 messages of the channel or of a thread and the end of the sequence, which is that
 * of the channel for both. One statement and thereby one snapshot, so that reading on from that end
 * misses nothing. Null without the channel or without the message that the thread hangs on.
 */
async function selectMessages(
  client: PoolClient,
  workspaceId: string,
  { channelId, threadId }: Place,
  part:
    { before: number | null } | { after: number } | { since: number | null },
  limit: number,
): Promise<Selected | null> {
  const position = threadId === null ? "position" : "thread_position";
  const inPlace = (m: string) =>
    `${m}.channel_id = $2 AND ${m}.thread_id ${threadId === null ? "IS NULL" : "= $5::uuid"}`;
  const [condition, order, shown, from, beyond] =
    "before" in part
      ? [
          `m.${position} < $3`,
          `m.${position} DESC`,
          "e.position DESC",
          part.before,
          `b.${position} >= $3`,
        ]
      : "after" in part
        ? [
            `m.${position} > $3`,
            `m.${position}`,
            "e.position",
            part.after,
            `b.${position} <= $3`,
          ]
        : ["m.seq > $3", "m.seq", "e.seq", part.since, "false"];
  const { rows } = await client.query<Selected>(
    `SELECT h.last_seq::float8 AS seq, ${instant("h.expired_before")} AS "expiredBefore",
            (SELECT COALESCE(json_agg(row_to_json(e) ORDER BY ${shown}), '[]')
               FROM (SELECT ${MESSAGE_COLUMNS} FROM chat_message m
                      WHERE ${inPlace("m")} AND ${condition}
                      ORDER BY ${order} LIMIT $4) e) AS messages,
            EXISTS (SELECT 1 FROM chat_message b WHERE ${inPlace("b")} AND ${beyond}) AS "isBeyond"
       FROM chat_channel c JOIN chat_head h ON h.channel_id = c.id
      WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL
        AND ($5::uuid IS NULL
             OR EXISTS (SELECT 1 FROM chat_message f WHERE f.id = $5::uuid AND f.channel_id = c.id AND f.thread_id IS NULL))`,
    [
      workspaceId,
      channelId,
      from ?? Number.MAX_SAFE_INTEGER,
      limit + 1,
      threadId,
    ],
  );
  return rows[0] ?? null;
}

export type ChatMessagePage = {
  /** The last one first. */
  items: ChatMessage[];
  /** Before which position the next page starts, null on the last one. */
  next: number | null;
  /** Whether others come after these. */
  hasNewer: boolean;
  /** The end of the sequence at that moment, for the changes. */
  seq: number;
};

function listPage(
  actor: Actor,
  workspaceId: string,
  place: Place,
  part: ChatMessagePart,
): Promise<ChatMessagePage | null> {
  return withActingAccount(actor, async (client) => {
    const { limit } = part;
    const found = await selectMessages(client, workspaceId, place, part, limit);
    if (!found) return null;
    const { seq, isBeyond } = found;
    const items = found.messages.slice(0, limit);
    const hasMore = found.messages.length > limit;
    if ("after" in part) {
      items.reverse();
      const next = isBeyond ? (items.at(-1)?.position ?? part.after + 1) : null;
      return { items, next, hasNewer: hasMore, seq };
    }
    const next = hasMore ? items.at(-1)!.position : null;
    return { items, next, hasNewer: isBeyond, seq };
  });
}

/**
 * The messages of a channel, the last one first, deleted ones included and replies left out.
 * Null when the channel does not exist for the actor.
 */
export function listChatMessages(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  page: ChatMessagePart,
): Promise<ChatMessagePage | null> {
  if (!areIds(workspaceId, channelId)) return Promise.resolve(null);
  return listPage(actor, workspaceId, { channelId, threadId: null }, page);
}

/** The replies to a message of a channel in the same way. Null as well when that is a reply itself. */
export function listChatReplies(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  threadId: string,
  page: ChatMessagePart,
): Promise<ChatMessagePage | null> {
  if (!areIds(workspaceId, channelId, threadId)) return Promise.resolve(null);
  return listPage(actor, workspaceId, { channelId, threadId }, page);
}

export type ChatMessageChanges =
  | {
      status: "ok";
      /** In the order of the last thing that happened to them. */
      items: ChatMessage[];
      /** Everything up to here is delivered. */
      seq: number;
      hasMore: boolean;
      /**
       * Whatever has its last reply, or else itself, before this moment is gone, as the workspace no longer keeps it
       * (ISO 8601, null while nothing is). As of the end: with hasMore a message may still have a later reply.
       */
      expiredBefore: string | null;
    }
  | { status: "not_found" }
  /** The position is not one of this sequence, as after a backup was restored. */
  | { status: "expired" };

function listSince(
  actor: Actor,
  workspaceId: string,
  place: Place,
  { after, limit }: { after: number | null; limit: number },
): Promise<ChatMessageChanges> {
  return withActingAccount<ChatMessageChanges>(actor, async (client) => {
    const found = await selectMessages(
      client,
      workspaceId,
      place,
      { since: after },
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
      expiredBefore: found.expiredBefore,
    };
  });
}

/**
 * The messages of a channel to which something happened after a position of its sequence, or only
 * the current position without one. Each message comes once, as it is now.
 */
export function listChatMessageChanges(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  part: { after: number | null; limit: number },
): Promise<ChatMessageChanges> {
  if (!areIds(workspaceId, channelId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return listSince(actor, workspaceId, { channelId, threadId: null }, part);
}

/** The same for the replies to a message, in the same sequence. */
export function listChatReplyChanges(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  threadId: string,
  part: { after: number | null; limit: number },
): Promise<ChatMessageChanges> {
  if (!areIds(workspaceId, channelId, threadId)) {
    return Promise.resolve({ status: "not_found" });
  }
  return listSince(actor, workspaceId, { channelId, threadId }, part);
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

/** How far the actor has read in a channel and what it is told of it, all of one moment. */
export type ChatReadState = {
  channelId: string;
  readPosition: number;
  /** Of the last message. */
  lastPosition: number;
  unread: number;
  /** See ChatChannel. */
  hidden: boolean;
  notify: ChatNotifyLevel;
  counts: boolean;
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
      `SELECT c.id AS "channelId", ${READ_COLUMNS}, o.hidden, o.notify_level AS notify, ${CHANNEL_COUNTS} AS counts
         FROM ${CHANNEL_TABLES}
        WHERE c.workspace_id = $1 AND c.id = ANY ($2) AND c.deleted_at IS NULL AND o.user_id IS NOT NULL`,
      [workspaceId, channelIds],
    );
    return rows;
  });
}

/** What happened in a channel and its threads after a position of its sequence. */
export type ChatNews = {
  channelId: string;
  /** Everything up to here is told. Beyond `after` when anything happened. */
  seq: number;
  after: number;
  /**
   * Each once and as it is now, in the order of its last number, replies among them. Null in an open channel that the
   * actor is not in: it learns only that something happened.
   */
  messages: ChatMessage[] | null;
  hasMore: boolean;
  /** Messages have gone in this part because the workspace no longer keeps them. Which ones tell the changes. */
  hasExpired: boolean;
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
    // text. The number of a message grows with the time at which it got it.
    const { rows } = await client.query<{
      channelId: string;
      after: number;
      last: number;
      expired: number;
      messages: ChatMessage[] | null;
    }>(
      // Apart from the messages, so that they are found by the number, not by reading the channel.
      `WITH told AS MATERIALIZED (
         SELECT h.channel_id, h.last_seq, h.expired_seq, o.user_id IS NOT NULL AS joined,
                COALESCE(w.seq,
                  (SELECT m.seq FROM chat_message m
                    WHERE m.channel_id = h.channel_id
                      AND m.changed_at < GREATEST(o.joined_at, now() - ${LATELY})
                    ORDER BY m.seq DESC LIMIT 1), 0) AS seq
           FROM unnest($2::uuid[], $3::bigint[]) w (channel_id, seq)
           JOIN chat_head h ON h.channel_id = w.channel_id AND h.workspace_id = $1
           LEFT JOIN own_chat_channel o ON o.channel_id = h.channel_id)
       SELECT t.channel_id AS "channelId", t.seq::float8 AS after, t.last_seq::float8 AS last,
              t.expired_seq::float8 AS expired,
              CASE WHEN t.joined THEN
                (SELECT COALESCE(json_agg(row_to_json(e) ORDER BY e.seq), '[]')
                   FROM (SELECT ${MESSAGE_COLUMNS} FROM chat_message m
                          WHERE m.channel_id = t.channel_id AND m.seq > t.seq
                          ORDER BY m.seq LIMIT $4) e) END AS messages
         FROM told t`,
      [workspaceId, ids, channels.map(({ after }) => after), limit + 1],
    );
    return rows.map(({ last, expired, messages, ...row }) => {
      const items = messages && messages.slice(0, limit);
      const hasMore = messages !== null && messages.length > limit;
      const seq = hasMore ? items!.at(-1)!.seq : last;
      const hasExpired = expired > row.after && expired <= seq;
      return { ...row, seq, messages: items, hasMore, hasExpired };
    });
  });
}

/** One message or reply; null when it does not exist for the actor. */
export function getChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<ChatMessage | null> {
  if (!areIds(workspaceId, channelId, messageId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) =>
    (await selectChannel(client, workspaceId, channelId))
      ? selectMessage(client, channelId, messageId)
      : null,
  );
}

/** own: the actor has written it itself, own_agent: an agent of the person who acts has. */
async function authorship(
  client: PoolClient,
  messageId: string,
): Promise<"own" | "own_agent" | "other"> {
  const { rows } = await client.query<{ by: "own" | "own_agent" | "other" }>(
    `SELECT CASE WHEN agent_id IS NOT DISTINCT FROM app.acting_agent() THEN 'own'
                 WHEN app.acting_token() IS NULL THEN 'own_agent' ELSE 'other' END AS by
       FROM chat_message WHERE id = $1 AND created_by = app.acting_account()`,
    [messageId],
  );
  return rows[0]?.by ?? "other";
}

export type WriteChatMessageResult =
  | { status: "created"; message: ChatMessage }
  /** The actor has written it here before. As it is now, which may be changed or deleted. */
  | { status: "existing"; message: ChatMessage }
  | {
      status:
        | "invalid_body"
        /** Some other message has it. Nothing tells which. */
        | "id_taken"
        /** Too many, or not all of them are different own files of the channel that hang on no message yet. */
        | "invalid_files";
    }
  | Closed;
export type WriteChatReplyResult =
  | WriteChatMessageResult
  | {
      status:
        /** What it replies to is a reply itself. */
        | "is_reply"
        /** Only agents have written there lately, and the actor is one. */
        | "needs_person";
    };

export type NewChatMessage = {
  id: string;
  /** May be empty with files. */
  body: string;
  /** Ids of files that were uploaded for the channel, see files.ts. */
  files?: string[];
};

async function write(
  actor: Actor,
  workspaceId: string,
  { channelId, threadId }: Place,
  { id, body, files = [] }: NewChatMessage,
): Promise<WriteChatReplyResult> {
  if (!areIds(workspaceId, channelId, threadId ?? channelId)) {
    return { status: "not_found" };
  }
  if (!(isComment(body) || (body === "" && files.length > 0))) {
    return { status: "invalid_body" };
  }
  if (files.length > CHAT_FILES_MAX || !files.every((file) => UUID.test(file)))
    return { status: "invalid_files" };
  return withActingAccount<WriteChatReplyResult>(actor, async (client) => {
    // Before the channel is held, as nobody else writes there meanwhile.
    const named = await readChatText(client, workspaceId, body);
    if (files.length > 0) await holdPlaceOfChat(client, channelId);
    const state = await holdChannel(client, workspaceId, channelId);
    if (state === "not_found") return { status: state };
    if (threadId !== null) {
      const first = await selectMessage(client, channelId, threadId);
      if (!first) return { status: "not_found" };
      if (first.threadId !== null) return { status: "is_reply" };
    }
    const before = await selectMessage(client, channelId, id);
    if (
      before &&
      before.threadId === (threadId?.toLowerCase() ?? null) &&
      (await authorship(client, id)) === "own"
    ) {
      return { status: "existing", message: before };
    }
    if (state !== "open") return { status: state };
    if (threadId !== null) {
      const { rows } = await client.query<{ waits: boolean }>(
        "SELECT app.chat_thread_waits_for_person($1) AS waits",
        [threadId],
      );
      if (rows[0]!.waits) return { status: "needs_person" };
    }
    // Nobody else attaches one while the channel is held.
    if (
      files.length > 0 &&
      !(await mayAttachChatFiles(client, channelId, files))
    ) {
      return { status: "invalid_files" };
    }
    const { rows } = await client.query<{ written: boolean }>(
      threadId === null
        ? "SELECT app.write_chat_message($1, $2, $3) AS written"
        : "SELECT app.write_chat_reply($1, $2, $3) AS written",
      [id, threadId ?? channelId, body],
    );
    if (!rows[0]!.written) return { status: "id_taken" };
    if (Object.values(named).some(({ length }) => length > 0)) {
      await storeChatLinks(client, id, named);
    }
    if (files.length > 0) await attachChatFiles(client, id, files);
    const message = (await selectMessage(client, channelId, id))!;
    return { status: "created", message };
  });
}

/** Writes a message under an id that the client has chosen. Writing it again does nothing. */
export const writeChatMessage = (
  actor: Actor,
  workspaceId: string,
  channelId: string,
  message: NewChatMessage,
) =>
  write(
    actor,
    workspaceId,
    { channelId, threadId: null },
    message,
  ) as Promise<WriteChatMessageResult>;

/**
 * The same as a reply to a message of the channel, also to a deleted one. From then on the actor
 * takes part in its thread, and so does whoever wrote that message. After ten messages of agents in a row a thread
 * takes no more of them until a person writes there.
 */
export const writeChatReply = (
  actor: Actor,
  workspaceId: string,
  channelId: string,
  threadId: string,
  reply: NewChatMessage,
): Promise<WriteChatReplyResult> =>
  write(actor, workspaceId, { channelId, threadId }, reply);

export type ChatMessageRefusal =
  | Closed
  | {
      status:
        | "forbidden"
        /** There is nothing left to change. */
        | "already_deleted"
        /** Without a text only a message with files stands. */
        | "invalid_body";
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
  if (!areIds(workspaceId, channelId, messageId)) {
    return { status: "not_found" };
  }
  return withActingAccount<
    { status: "amended"; message: ChatMessage } | ChatMessageRefusal
  >(actor, async (client) => {
    const named =
      body === null ? null : await readChatText(client, workspaceId, body);
    const state = await holdChannel(client, workspaceId, channelId);
    const message =
      state === "not_found"
        ? null
        : await selectMessage(client, channelId, messageId);
    if (!message) return { status: "not_found" };
    if (state !== "open") return { status: state };
    const by = await authorship(client, messageId);
    if (by === "own_agent" && body !== null) return { status: "forbidden" };
    if (by === "other") {
      const { rows } = await client.query<{ manages: boolean }>(
        "SELECT app.manages_chat_channel($1) AS manages",
        [channelId],
      );
      if (body !== null || !rows[0]!.manages) return { status: "forbidden" };
    }
    if (message.deletedAt !== null) return { status: "already_deleted" };
    const conflict = versionConflict(message, version);
    if (conflict) return conflict;
    if (body === "" && message.files.length === 0) {
      return { status: "invalid_body" };
    }
    if (body === message.body) return { status: "amended", message };
    await client.query("SELECT app.change_chat_message($1, $2)", [
      messageId,
      body,
    ]);
    if (named) await storeChatLinks(client, messageId, named);
    return {
      status: "amended",
      message: (await selectMessage(client, channelId, messageId))!,
    };
  });
}

export type ChangeChatMessageResult =
  { status: "changed"; message: ChatMessage } | ChatMessageRefusal;

/** Gives an own message or reply another text, never that of an own agent. The one before is not kept, its files stay. */
export async function changeChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  input: { body: string; version: number },
): Promise<ChangeChatMessageResult> {
  if (!isComment(input.body) && input.body !== "") {
    return { status: "invalid_body" };
  }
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
 * Deletes the text, the reactions and the files for good and leaves an entry without them, whose
 * thread goes on. A file that was copied to a place stays there.
 * For whoever wrote the message or reply, the person of the agent that did, and whoever manages the channel.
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
