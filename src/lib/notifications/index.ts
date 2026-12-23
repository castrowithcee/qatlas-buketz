import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
// Not through the index, which leads back here.
import { entryActor, instant, micros, type EntryActor } from "@/lib/tasks/sql";
import { MAX_UNREAD_COUNT, NOTIFICATION_DAYS } from "./rules";

export * from "./mentions";
export * from "./rules";

/**
 * Notifications of an account. They arise with what they tell of, in its transaction (see
 * notifyMentions). Only the account they are for reads them, and only while the actor sees the task:
 * otherwise a notification does not exist, neither in the list nor in a number. The policies of
 * app.notification hold all of that. Queries for several name the account as well, because only then an
 * index serves them: the policies also have a case for the worker.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Notification = {
  id: string;
  event: "mention";
  actor: EntryActor;
  /** Where the task can be opened: one of its projects that the actor sees. */
  workspaceId: string;
  projectId: string;
  taskId: string;
  taskTitle: string;
  commentId: string;
  createdAt: string;
  /** Null while it is unread. */
  readAt: string | null;
};
/** The place of a notification in the list, newest first. */
export type NotificationPosition = { at: string; id: string };

/** The notifications of the actor, the newest first. */
export function listNotifications(
  actor: Actor,
  input: {
    unread?: boolean;
    limit: number;
    after: NotificationPosition | null;
  },
): Promise<{ items: Notification[]; next: NotificationPosition | null }> {
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Notification & { at: string }>(
      `SELECT n.id, n.event, ${entryActor("c")} AS actor, t.workspace_id AS "workspaceId",
              (SELECT tp.project_id FROM task_project tp WHERE tp.task_id = n.task_id
                ORDER BY tp.project_id LIMIT 1) AS "projectId",
              n.task_id AS "taskId", t.title AS "taskTitle", n.comment_id AS "commentId",
              ${instant("n.created_at")} AS "createdAt", ${instant("n.read_at")} AS "readAt",
              ${micros("n.created_at")}::text AS at
         FROM notification n
         JOIN task t ON t.id = n.task_id
         JOIN task_comment c ON c.id = n.comment_id
        WHERE n.account_id = $4
          AND ($1::bigint IS NULL OR (n.created_at, n.id) <
                (timestamptz 'epoch' + $1::bigint * interval '1 microsecond', $2::uuid))
          ${input.unread ? "AND n.read_at IS NULL" : ""}
        ORDER BY n.created_at DESC, n.id DESC
        LIMIT $3`,
      [
        input.after?.at ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        actor.accountId,
      ],
    );
    const rows = result.rows
      .slice(0, input.limit)
      .map(({ at, ...notification }) => ({ at, notification }));
    const last = rows.at(-1);
    return {
      items: rows.map(({ notification }) => notification),
      next:
        last && result.rows.length > input.limit
          ? { at: last.at, id: last.notification.id }
          : null,
    };
  });
}

/** How many notifications of the actor are unread, at most MAX_UNREAD_COUNT. */
export function countUnreadNotifications(actor: Actor): Promise<number> {
  return withActingAccount(actor, async (client) => {
    const result = await client.query<{ unread: number }>(
      `SELECT count(*)::int AS unread
         FROM (SELECT 1 FROM notification
                WHERE account_id = $1 AND read_at IS NULL LIMIT $2) n`,
      [actor.accountId, MAX_UNREAD_COUNT],
    );
    return result.rows[0]!.unread;
  });
}

/** Marks a notification as read. False when it does not exist for the actor. */
export async function markNotificationRead(
  actor: Actor,
  notificationId: string,
): Promise<boolean> {
  if (!UUID.test(notificationId)) return false;
  return withActingAccount(actor, async (client) => {
    const read = await client.query(
      "UPDATE notification SET read_at = COALESCE(read_at, now()) WHERE id = $1",
      [notificationId],
    );
    return read.rowCount === 1;
  });
}

/**
 * Marks all notifications of the actor as read, up to and including `upTo` if it is given: what
 * arrived after the newest one a person saw stays unread. Returns how many it marked, null when
 * `upTo` does not exist for the actor.
 */
export async function markAllNotificationsRead(
  actor: Actor,
  upTo: string | null = null,
): Promise<number | null> {
  if (upTo !== null && !UUID.test(upTo)) return null;
  return withActingAccount(actor, async (client) => {
    if (upTo !== null) {
      const newest = await client.query(
        "SELECT 1 FROM notification WHERE id = $1",
        [upTo],
      );
      if (!newest.rowCount) return null;
    }
    const read = await client.query(
      `UPDATE notification SET read_at = now()
        WHERE account_id = $2 AND read_at IS NULL
          AND ($1::uuid IS NULL OR (created_at, id) <=
                (SELECT l.created_at, l.id FROM notification l WHERE l.id = $1))`,
      [upTo, actor.accountId],
    );
    return read.rowCount ?? 0;
  });
}

/** Deletes notifications older than NOTIFICATION_DAYS, read or not. For the worker. */
export async function deleteExpiredNotifications(): Promise<void> {
  await query(
    "DELETE FROM notification WHERE created_at <= now() - make_interval(days => $1)",
    [NOTIFICATION_DAYS],
  );
}
