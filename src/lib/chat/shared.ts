import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { INLINE_CONTENT_TYPES } from "@/lib/files/rules";
import type { ScanStatus } from "@/lib/files/shown";
import { recordChange } from "@/lib/sync";
import { instant, personSql, type EntryActor } from "@/lib/tasks/sql";
import {
  CHAT_REACTION_PEOPLE_SHOWN,
  CHAT_THREAD_PEOPLE_SHOWN,
  type ChatChannelKind,
  type ChatLinkKind,
  type ChatNotifyLevel,
} from "./rules";

/** What the files of this module share. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether there can be something with these ids for the actor at all. For a token there is no chat. */
export const mayExist = (actor: Actor, ...ids: string[]) =>
  actor.tokenId === undefined && ids.every((id) => UUID.test(id));

/** SQL for the EntryActor of an account. Nobody but a person does anything here. */
export const personActor = (account: string) =>
  `json_build_object('type', 'account', 'tokenName', NULL, 'account', ${personSql(account)})`;

export type ChatChannel = {
  id: string;
  workspaceId: string;
  /** place: that of a project or teamspace, which only switchPlaceChat makes. direct: see direct.ts. */
  kind: ChatChannelKind | "place" | "direct";
  /** The one that everybody in the workspace but its guests is in. */
  general: boolean;
  /** A direct conversation has none of its own and is called like the other person. */
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  /** Of the channel of a place: whether the place is. */
  archived: boolean;
  /** Whose channel it is, null for every other kind. */
  place: { id: string; kind: "project" | "teamspace"; name: string } | null;
  /** With whom the direct conversation is, null for every other kind. */
  person: (ChatPerson & { deleted: boolean }) | null;
  /** Of the channel of a place: whether a guest of the workspace sees that place as well. Null for every other kind. */
  guests: boolean | null;
  /** Whether the actor is in it. An open one can also be read without. In that of a place is whoever sees the place. */
  joined: boolean;
  /** Whether the actor may write in it now. */
  canWrite: boolean;
  /** Whether the actor manages it. */
  canManage: boolean;
  /** The actor has taken it out of its list. Only the channel of a place, and a direct conversation until the next message. */
  hidden: boolean;
  /** Null for the channel of a place, which has no members of its own, and for a direct conversation. */
  memberCount: number | null;
  /** The place of the last message, also of one that is gone. 0 when there never was one. */
  lastPosition: number;
  /** The place of the last message that the actor has read, null when it is not in the channel. */
  readPosition: number | null;
  /** Messages of others after it that are not deleted, null when the actor is not in the channel. */
  unread: number | null;
  /** What of it the actor is told, null when it is not in the channel. In a direct conversation never mentions. */
  notify: ChatNotifyLevel | null;
  /** Whether what is unread belongs in the number at the chat, unless the channel is hidden or archived. */
  counts: boolean;
  version: number;
};

// From the numbers of the head, so that only what does not count is looked at, not every message. Up to
// expired_through the numbers say nothing any more, but few messages are left there.
const READ_THROUGH = "GREATEST(o.read_position, h.expired_through)";
export const UNREAD_MESSAGES = `CASE WHEN o.user_id IS NOT NULL THEN
         (h.last_position - ${READ_THROUGH}
           - (SELECT count(*) FROM chat_message x
               WHERE x.channel_id = c.id AND x.position > ${READ_THROUGH} AND x.deleted_at IS NOT NULL)
           - (SELECT count(*) FROM chat_message x
               WHERE x.channel_id = c.id AND x.position > ${READ_THROUGH} AND x.deleted_at IS NULL
                 AND x.created_by = o.user_id)
           + CASE WHEN o.read_position >= h.expired_through THEN 0 ELSE
             (SELECT count(*) FROM chat_message x
               WHERE x.channel_id = c.id AND x.position > o.read_position AND x.position <= h.expired_through
                 AND x.deleted_at IS NULL AND x.created_by IS DISTINCT FROM o.user_id) END)::float8 END`;
/** How far the account of the membership o has read, as part of a query of CHANNEL_TABLES. */
export const READ_COLUMNS = `h.last_position::float8 AS "lastPosition",
       o.read_position::float8 AS "readPosition", ${UNREAD_MESSAGES} AS unread`;
/** Whether the actor wants to see this event in the app. Asked once for all rows of a query. */
export const eventCounts = (event: "chat_direct" | "chat_reply") =>
  `(SELECT s.in_app FROM app.notification_channels(app.acting_account(), '${event}') s)`;
/** See ChatChannel.counts, for the channel c with the own membership o. */
export const CHANNEL_COUNTS = `(COALESCE(o.notify_level, 'muted') <> 'muted'
         AND (c.kind <> 'direct' OR ${eventCounts("chat_direct")}))`;

const PARTNER_SQL = `FROM chat_direct_member cd JOIN auth_user cu ON cu.id = cd.other_id
        WHERE cd.channel_id = c.id AND cd.user_id = app.acting_account()`;
/** The name of the channel c. */
export const CHANNEL_NAME = `COALESCE(c.name, (SELECT cu.name ${PARTNER_SQL}))`;
/** Brings the place of the channel c along, for ARCHIVED. */
export const PLACE_TABLES = `LEFT JOIN project cp ON cp.id = c.place_id
       LEFT JOIN teamspace ct ON ct.id = c.place_id`;
/** Whether the channel c is archived, or its place. */
export const ARCHIVED = `COALESCE(c.archived_at, cp.archived_at, ct.archived_at) IS NOT NULL`;
/**
 * Columns of the channel c, for the actor whose own membership in it is o. The rights in the places are
 * asked for once for all channels, not for each.
 */
export const CHANNEL_COLUMNS = `c.id, c.workspace_id AS "workspaceId", c.kind, c.is_general AS general, ${CHANNEL_NAME} AS name,
       c.description, ${ARCHIVED} AS archived,
       CASE WHEN c.place_id IS NOT NULL THEN json_build_object('id', c.place_id,
         'kind', CASE WHEN cp.id IS NULL THEN 'teamspace' ELSE 'project' END, 'name', COALESCE(cp.name, ct.name)) END AS place,
       CASE WHEN c.kind = 'direct' THEN
         (SELECT json_build_object('id', cu.id, 'name', cu.name, 'deleted', cu.deleted_at IS NOT NULL) ${PARTNER_SQL}) END AS person,
       CASE WHEN c.place_id IS NOT NULL THEN c.place_id IN (SELECT app.places_with_guests($1)) END AS guests,
       o.user_id IS NOT NULL AS joined, c.id IN (SELECT app.writable_chat_channels()) AS "canWrite",
       CASE c.kind WHEN 'place' THEN c.place_id IN (SELECT app.places_with_permission('project.manage'))
         ELSE COALESCE(o.manages, false)
           OR (c.kind = 'open' AND (SELECT app.has_workspace_permission($1, 'workspace_settings.manage'))) END AS "canManage",
       COALESCE(o.hidden, false) AS hidden,
       CASE WHEN c.kind IN ('open', 'private') THEN
         (SELECT count(*)::integer FROM chat_channel_member m WHERE m.channel_id = c.id) END AS "memberCount",
       ${READ_COLUMNS}, o.notify_level AS notify, ${CHANNEL_COUNTS} AS counts, c.version`;
export const CHANNEL_TABLES = `chat_channel c
       JOIN chat_head h ON h.channel_id = c.id
       LEFT JOIN own_chat_channel o ON o.channel_id = c.id
       ${PLACE_TABLES}`;

/** Why nobody comes into the channel or out of it: that follows from the place, or it is between two people. */
export type Fixed = { status: "of_place" | "direct" };
export const fixedMembers = ({ place, person }: ChatChannel): Fixed | null =>
  place ? { status: "of_place" } : person ? { status: "direct" } : null;

/** The channel, when it is one of the workspace that the acting account may read. */
export async function selectChannel(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
  channelId: string,
): Promise<ChatChannel | null> {
  const { rows } = await client.query<ChatChannel>(
    `SELECT ${CHANNEL_COLUMNS} FROM ${CHANNEL_TABLES}
      WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL`,
    [workspaceId, channelId],
  );
  return rows[0] ?? null;
}

/**
 * Serializes changes to a channel and who is in it, before every other lock. Rights and version are
 * read after it.
 */
export async function lockChannel(
  client: Pick<PoolClient, "query">,
  channelId: string,
): Promise<void> {
  await client.query("SELECT app.lock_chat_channel($1)", [channelId]);
}

/**
 * Locks a channel and runs change with it. To a token no channel exists, and a hidden one is as
 * good as none, so that nothing tells of it.
 */
export function withChannel<T>(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  change: (client: PoolClient, channel: ChatChannel) => Promise<T>,
): Promise<T | { status: "not_found" }> {
  if (
    actor.tokenId !== undefined ||
    !UUID.test(workspaceId) ||
    !UUID.test(channelId)
  ) {
    return Promise.resolve({ status: "not_found" });
  }
  return withActingAccount<T | { status: "not_found" }>(
    actor,
    async (client) => {
      await lockChannel(client, channelId);
      const channel = await selectChannel(client, workspaceId, channelId);
      return channel ? change(client, channel) : { status: "not_found" };
    },
  );
}

export type ChatPerson = { id: string; name: string };

export type ChatReactionSummary = {
  emoji: string;
  count: number;
  /** Whether the actor is one of them. */
  reacted: boolean;
  /** The first of them, up to CHAT_REACTION_PEOPLE_SHOWN. */
  people: ChatPerson[];
};

/** The thread of a message of a channel. */
export type ChatThreadSummary = {
  /** Deleted ones left out, at least one. */
  replies: number;
  lastReplyAt: string;
  /** The first who took part, up to CHAT_THREAD_PEOPLE_SHOWN. */
  people: ChatPerson[];
};

/** Something that a message names. Whoever reads it need not see the target, see link-targets.ts. */
export type ChatLink = {
  kind: ChatLinkKind;
  id: string;
  /** The task that was made from the message, see message-task.ts. */
  madeHere: boolean;
};

/** A file that a message has attached. Its content is at the same addresses as that of any other, see getDownload. */
export type ChatFile = {
  id: string;
  name: string;
  /** Determined from the content. */
  contentType: string;
  /** In bytes. */
  size: number;
  /**
   * pending: only whoever sent it gets the content until the scan has released it. blocked: nobody does.
   */
  scanStatus: ScanStatus;
  /** Whether it is a picture that everybody who reads the message can load. */
  hasPreview: boolean;
};

/** A message of a channel, or a reply in the thread of one. */
export type ChatMessage = {
  id: string;
  /** The message that it replies to, null for a message of the channel. */
  threadId: string | null;
  /**
   * Its place in the channel or in its thread, which it keeps. Counts up from 1. In a channel some are missing once the
   * workspace no longer keeps their messages, see retention.ts.
   */
  position: number;
  /**
   * The number of the last thing that happened to it in the sequence of the channel: it was
   * written, changed or deleted, got a reply or lost one, got a reaction or lost one, a task was
   * made from it, or the scan of one of its files came to a result.
   */
  seq: number;
  /** Always a person. */
  author: EntryActor;
  /** Markdown like a comment, untrusted. Null once the message is deleted, and may be empty when it has files. */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** Of the text. */
  version: number;
  /** Counts all that happened to it, so that of two copies the one with the higher number is newer. */
  revision: number;
  /** Null without a reply, and for a reply. */
  thread: ChatThreadSummary | null;
  /** The emoji that came first at first. */
  reactions: ChatReactionSummary[];
  /** In the order of the text, the task that was made from it at the end. */
  links: ChatLink[];
  /** Whom it mentions, as far as they may read it, by name. */
  mentions: ChatPerson[];
  /** In the order in which they were attached. */
  files: ChatFile[];
};

// The files themselves are hidden from this query. Most messages have none.
const FILES = `CASE WHEN EXISTS (SELECT 1 FROM chat_message_file mf WHERE mf.message_id = m.id) THEN
    (SELECT COALESCE(json_agg(json_build_object('id', f.id, 'name', f.name, 'contentType', f.content_type,
              'size', f.size, 'scanStatus', f.scan_state,
              'hasPreview', f.scan_state IN ('clean', 'unscanned')
                AND f.content_type IN (${[...INLINE_CONTENT_TYPES].map((type) => `'${type}'`).join(", ")}))
              ORDER BY f.place), '[]')
       FROM app.chat_message_files(m.id) f) ELSE '[]' END`;

/** Columns of the message m. */
export const MESSAGE_COLUMNS = `m.id, m.thread_id AS "threadId",
  COALESCE(m.position, m.thread_position)::float8 AS position, m.seq::float8 AS seq,
  ${personActor("m.created_by")} AS author,
  m.body, ${instant("m.created_at")} AS "createdAt", ${instant("m.edited_at")} AS "editedAt",
  ${instant("m.deleted_at")} AS "deletedAt", m.version, m.revision,
  (SELECT json_build_object('replies', mt.replies, 'lastReplyAt', ${instant("mt.last_reply_at")},
            'people', (SELECT COALESCE(json_agg(${personSql("tm.user_id")} ORDER BY tm.joined_at, tm.user_id), '[]')
                         FROM (SELECT p.user_id, p.joined_at FROM chat_thread_member p WHERE p.thread_id = mt.id
                                ORDER BY p.joined_at, p.user_id LIMIT ${CHAT_THREAD_PEOPLE_SHOWN}) tm))
     FROM chat_thread mt WHERE mt.id = m.id AND mt.replies > 0) AS thread,
  (SELECT COALESCE(json_agg(json_build_object('emoji', e.emoji, 'count', e.count, 'reacted', e.reacted,
            'people', (SELECT json_agg(${personSql("er.user_id")} ORDER BY er.created_at, er.user_id)
                         FROM (SELECT r.user_id, r.created_at FROM chat_reaction r
                                WHERE r.message_id = m.id AND r.emoji = e.emoji
                                ORDER BY r.created_at, r.user_id LIMIT ${CHAT_REACTION_PEOPLE_SHOWN}) er))
            ORDER BY e.first, e.emoji), '[]')
     FROM (SELECT r.emoji, count(*)::integer AS count, bool_or(r.user_id = app.acting_account()) AS reacted,
                  min(r.created_at) AS first
             FROM chat_reaction r WHERE r.message_id = m.id GROUP BY r.emoji) e) AS reactions,
  (SELECT COALESCE(json_agg(json_build_object('kind', e.kind, 'id', e.id, 'madeHere', e.made) ORDER BY e.made, e.place), '[]')
     FROM (SELECT l.kind, l.target_id AS id, l.place, false AS made
             FROM chat_message_link l WHERE l.message_id = m.id AND l.target_id IS DISTINCT FROM m.task_id
           UNION ALL
           SELECT 'task', m.task_id, 0, true WHERE m.task_id IS NOT NULL) e) AS links,
  (SELECT COALESCE(json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY lower(u.name), u.id), '[]')
     FROM chat_message_mention x JOIN auth_user u ON u.id = x.user_id WHERE x.message_id = m.id) AS mentions,
  ${FILES} AS files`;

/** The message or reply, when it is one of the channel. */
export async function selectMessage(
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

/** Why nobody writes in the channel, or not the actor. */
export type Closed = {
  status:
    | "not_found"
    /** It may read the channel, but is not in it. */
    | "not_joined"
    /** It sees the place of the channel, but may not comment there, or cannot write to the other person. */
    | "read_only"
    | "archived";
};

/**
 * Holds the sequence of the channel until the commit and with it the right to write: whoever
 * archives or deletes the channel or takes the actor out of it waits. Call it before anything else.
 */
export async function holdChannel(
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

/** The row is locked by lockChannel already, which lets those wait less that only refer to it than lockVersion. */
export const versionConflict = (
  { version }: { version: number },
  expected: number,
): VersionConflict | null =>
  version === expected
    ? null
    : { status: "version_conflict", currentVersion: version };

export const recordChannel = (
  client: PoolClient,
  { id, workspaceId, version }: ChatChannel,
): Promise<void> =>
  recordChange(client, {
    workspaceId,
    projectId: null,
    objectType: "chat_channel",
    objectId: id,
    kind: "upsert",
    version,
  });

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type ChatCursor = { name: string; id: string };

/** Cuts off the extra row, which only tells that another page follows, and the sort name. */
export function pageOf<Row extends { id: string; sortName: string }>(
  rows: Row[],
  limit: number,
): { items: Omit<Row, "sortName">[]; next: ChatCursor | null } {
  const last = rows[limit - 1];
  return {
    items: rows.slice(0, limit).map((row) => {
      const item: Omit<Row, "sortName"> & { sortName?: string } = { ...row };
      delete item.sortName;
      return item;
    }),
    next:
      rows.length > limit && last ? { name: last.sortName, id: last.id } : null,
  };
}
