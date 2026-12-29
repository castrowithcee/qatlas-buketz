import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { recordChange } from "@/lib/sync";
import { personSql } from "@/lib/tasks/sql";
import type { ChatChannelKind } from "./rules";

/** What the files of this module share. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** SQL for the EntryActor of an account. Nobody but a person does anything here. */
export const personActor = (account: string) =>
  `json_build_object('type', 'account', 'tokenName', NULL, 'account', ${personSql(account)})`;

export type ChatChannel = {
  id: string;
  workspaceId: string;
  /** place: that of a project or teamspace, which only switchPlaceChat makes. */
  kind: ChatChannelKind | "place";
  /** The one that everybody in the workspace but its guests is in. */
  general: boolean;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  /** Of the channel of a place: whether the place is. */
  archived: boolean;
  /** Whose channel it is, null for every other kind. */
  place: { id: string; kind: "project" | "teamspace"; name: string } | null;
  /** Of the channel of a place: whether a guest of the workspace sees that place as well. Null for every other kind. */
  guests: boolean | null;
  /** Whether the actor is in it. An open one can also be read without. In that of a place is whoever sees the place. */
  joined: boolean;
  /** Whether the actor may write in it now. */
  canWrite: boolean;
  /** Whether the actor manages it. */
  canManage: boolean;
  /** The actor has taken it out of its list. Only the channel of a place. */
  hidden: boolean;
  /** Null for the channel of a place, which has no members of its own. */
  memberCount: number | null;
  /** The place of the last message, 0 when there is none. */
  lastPosition: number;
  /** The place of the last message that the actor has read, null when it is not in the channel. */
  readPosition: number | null;
  /** Messages of others after it that are not deleted, null when the actor is not in the channel. */
  unread: number | null;
  version: number;
};

// From the numbers of the head, so that only what does not count is looked at, not every message.
const UNREAD = `CASE WHEN o.user_id IS NOT NULL THEN
         (h.last_position - o.read_position
           - (SELECT count(*) FROM chat_message x
               WHERE x.channel_id = c.id AND x.position > o.read_position AND x.deleted_at IS NOT NULL)
           - (SELECT count(*) FROM chat_message x
               WHERE x.channel_id = c.id AND x.position > o.read_position AND x.deleted_at IS NULL
                 AND x.created_by = o.user_id))::float8 END`;
/** How far the account of the membership o has read, as part of a query of CHANNEL_TABLES. */
export const READ_COLUMNS = `h.last_position::float8 AS "lastPosition",
       o.read_position::float8 AS "readPosition", ${UNREAD} AS unread`;

/** Whether the channel c of CHANNEL_TABLES is archived. */
export const ARCHIVED = `COALESCE(c.archived_at, cp.archived_at, ct.archived_at) IS NOT NULL`;
/**
 * Columns of the channel c, for the actor whose own membership in it is o. The rights in the places are
 * asked for once for all channels, not for each.
 */
export const CHANNEL_COLUMNS = `c.id, c.workspace_id AS "workspaceId", c.kind, c.is_general AS general, c.name,
       c.description, ${ARCHIVED} AS archived,
       CASE WHEN c.place_id IS NOT NULL THEN json_build_object('id', c.place_id,
         'kind', CASE WHEN cp.id IS NULL THEN 'teamspace' ELSE 'project' END, 'name', COALESCE(cp.name, ct.name)) END AS place,
       CASE WHEN c.place_id IS NOT NULL THEN c.place_id IN (SELECT app.places_with_guests($1)) END AS guests,
       o.user_id IS NOT NULL AS joined, c.id IN (SELECT app.writable_chat_channels()) AS "canWrite",
       CASE c.kind WHEN 'place' THEN c.place_id IN (SELECT app.places_with_permission('project.manage'))
         ELSE COALESCE(o.manages, false)
           OR (c.kind = 'open' AND (SELECT app.has_workspace_permission($1, 'workspace_settings.manage'))) END AS "canManage",
       COALESCE(o.hidden, false) AS hidden,
       CASE WHEN c.place_id IS NULL THEN
         (SELECT count(*)::integer FROM chat_channel_member m WHERE m.channel_id = c.id) END AS "memberCount",
       ${READ_COLUMNS}, c.version`;
export const CHANNEL_TABLES = `chat_channel c
       JOIN chat_head h ON h.channel_id = c.id
       LEFT JOIN own_chat_channel o ON o.channel_id = c.id
       LEFT JOIN project cp ON cp.id = c.place_id
       LEFT JOIN teamspace ct ON ct.id = c.place_id`;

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
