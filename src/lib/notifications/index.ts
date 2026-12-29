import type { AuditAlert } from "@/lib/audit/alerts";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
// Not through the index, which leads back here.
import {
  entryActor,
  instant,
  micros,
  utcDate,
  type EntryActor,
} from "@/lib/tasks/sql";
import { shortIdSql } from "@/lib/tasks/short-id";
import { seesPastSql } from "@/lib/pages/read";
import type { ChatChannel } from "@/lib/chat";
import type { InspectionEventKind } from "@/lib/inspection/log";
import type { InspectionRule } from "@/lib/inspection/rules";
import {
  MAX_UNREAD_COUNT,
  NOTIFICATION_DAYS,
  type DeadlineKind,
  type ReviewKind,
  type ToldEvent,
} from "./rules";

export * from "./chat";
export * from "./deadlines";
export * from "./mentions";
export * from "./page-reviews";
export * from "./quiet-hours";
export * from "./rules";
export * from "./settings";
export * from "./token-expiry";
export * from "./watch";

/**
 * Notifications of an account. A mention in a comment arises with that (see notifyMentions), everything
 * else in the worker (see deliverNotification, tellTextMentions, tellDeadlines, tellPageReviews and tellTokenExpiry). Only the account
 * they are for reads them, and only while the actor sees the object: otherwise a notification does not exist,
 * neither in the list nor in a number. The policies of app.notification hold all of that. Queries for
 * several name the account as well, because only then an index serves them: the policies also have a
 * case for the worker.
 *
 * What the account does not want to see in the app (in_app) is left out of the list and all numbers, but
 * can still be sent to a phone and opened from there. So it is with everything of the chat but mentions.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Notification = {
  id: string;
  /** The last thing that happened. */
  event: ToldEvent;
  /** Everything that happened, each kind once in the order of the first time. */
  events: ToldEvent[];
  /** How often something happened. */
  count: number;
  /** Of the last event. Null when the actor may not know who acted, see KNOWS. */
  actor: EntryActor | null;
  /** Null only for the end of a token, which belongs to the account alone. */
  workspaceId: string | null;
  /** The project itself, or one the actor sees where the task or page can be opened. */
  projectId: string | null;
  projectName: string | null;
  /** Of a page in a teamspace. */
  teamspaceId: string | null;
  /** Of a page in a personal area. */
  personalId: string | null;
  /** Without a task and a page it is about the project. */
  taskId: string | null;
  taskTitle: string | null;
  taskShortId: string | null;
  pageId: string | null;
  pageTitle: string | null;
  /** Null, like the four below, unless it is about an entry of a base. */
  baseEntryId: string | null;
  /** The value of its first field, null also when that is empty. */
  baseEntryName: string | null;
  baseTableId: string | null;
  baseId: string | null;
  baseName: string | null;
  /** Only of a mention in a comment, of the task or the entry. */
  commentId: string | null;
  /** Only of a mention on a page. The block may be gone by now. */
  blockId: string | null;
  /**
   * Only of a deadline: the tasks the actor still sees, at most 100. count and events tell of these
   * alone. With a single one it is also in taskId.
   */
  deadlines:
    | { taskId: string; shortId: string; title: string; kind: DeadlineKind }[]
    | null;
  /** Only of a token that ends soon. expiresAt: the end that was told. Only for a person. */
  apiToken: {
    id: string;
    name: string;
    expiresAt: string;
    /** The agent of a workspace that it belongs to, null for an own token. */
    workspaceAgent: { name: string; workspaceId: string } | null;
  } | null;
  /** Only of a page that is to be checked again, which is in pageId. */
  review: {
    /** soon: a week before. due: on the day itself, or later when that was missed. */
    kind: ReviewKind;
    /** The day that was told, YYYY-MM-DD. */
    dueOn: string;
    /** Whether that day still counts for the page. Not once it was checked or another day set. */
    isOpen: boolean;
    /** Told to whoever manages the place, because the responsible person does not see the page. */
    standsIn: boolean;
  } | null;
  /** Only of an inspection of a personal area, of the rules for it or of the deletion of one. */
  inspection: NotifiedInspection | null;
  /** Only of the deletion of the workspace or its end. restorableUntil: null unless an owner can still take it back. */
  workspace: { name: string; restorableUntil: string | null } | null;
  /** Only of the domain of a public teamspace. */
  domain: { hostname: string } | null;
  /** Only of a public app that will soon take no more entries. */
  publicApp: { id: string; name: string; baseId: string } | null;
  /** Only of an agent of the workspace that nobody is responsible for any more. */
  workspaceAgent: { id: string; name: string } | null;
  /** Only of an alert of the audit log: the last one of this actor and action that no owner has checked. */
  alert: NotifiedAlert | null;
  /** Only of the chat: where the last message stands that it counts. Only for a person. */
  chat: NotifiedChat | null;
  /** The day of the last event in UTC. */
  createdOn: string;
  /** Its time, null like the actor. */
  createdAt: string | null;
  /** Null while it is unread. */
  readAt: string | null;
};
/** open: how many alerts of the same actor and action there are, this one included. */
export type NotifiedAlert = AuditAlert & { open: number };
export type NotifiedChat = {
  channelId: string;
  kind: ChatChannel["kind"];
  /** A conversation is called like the other person or agent. */
  channelName: string;
  /** Null for a message of the channel itself. */
  threadId: string | null;
  messageId: string;
};
export type NotifiedInspection = {
  /** Null for a rule and for a deletion. */
  id: string | null;
  kind: InspectionEventKind;
  /** Null when it is about the area of the account itself. */
  memberName: string | null;
  /** Whether the account itself is the one who looks into the area. */
  own: boolean;
  reason: string | null;
  openedAt: string | null;
  endsAt: string | null;
  closedAt: string | null;
  rule: InspectionRule | null;
  value: string | null;
  /** Of a deletion the day it was announced for. */
  appliesAt: string | null;
};
/** The place of a notification in the list, newest first. */
export type NotificationPosition = { at: string; id: string };

const historyIn = (place: string) =>
  `(${place} IN (SELECT app.places_with_permission('project.history'))) IS TRUE`;
/**
 * Whether the actor may know who acted last on the notification n and at what time: like everywhere
 * only with the history, for a page that of the time, also of a mention in a description or on a page. Comments show it to
 * everybody who sees the task or the entry. About a project a comment tells nothing, because its task may have
 * become hidden since. A deadline and a page to check again tell of nobody.
 */
const KNOWS = `CASE
  WHEN n.task_id IS NOT NULL THEN n.comment_id IS NOT NULL OR n.event = 'comment' OR EXISTS (
    SELECT 1 FROM task_project tp WHERE tp.task_id = n.task_id AND tp.grants AND ${historyIn("tp.project_id")})
  WHEN n.base_entry_id IS NOT NULL THEN n.base_comment_id IS NOT NULL OR n.event = 'comment' OR EXISTS (
    SELECT 1 FROM base_entry be WHERE be.id = n.base_entry_id AND ${historyIn("be.base_id")})
  WHEN n.page_id IS NOT NULL THEN EXISTS (
    SELECT 1 FROM page p WHERE p.id = n.page_id AND ${seesPastSql("n.created_at")})
  WHEN COALESCE(n.workspace_id, n.api_token_id, n.review_page_id, n.chat_channel_id) IS NOT NULL THEN true
  ELSE ${historyIn("n.project_id")} END`;
/** Of an alert, whose actor is told from the audit log. Null for somebody without an account. */
const ALERT_ACTOR = `CASE WHEN al.alert #>> '{actor,account,id}' IS NOT NULL THEN json_build_object(
  'type', CASE al.alert #>> '{actor,type}' WHEN 'token' THEN 'agent' ELSE 'account' END,
  'tokenName', al.alert #>> '{actor,token,name}',
  'account', json_strip_nulls(json_build_object('id', al.alert #>> '{actor,account,id}',
    'name', al.alert #>> '{actor,account,name}', 'workspaceAgent', al.alert #> '{actor,account,workspaceAgent}'))) END`;
/** What n is sorted by. The order and the cursor must not tell a time that is not shown. */
const SHOWN_AT = `CASE WHEN ${KNOWS} THEN n.created_at ELSE date_trunc('day', n.created_at, 'UTC') END`;

/** The notifications of the actor, the newest first. */
export function listNotifications(
  actor: Actor,
  input: {
    unread?: boolean;
    /** Only this one, also when the app does not list it. */
    id?: string;
    limit: number;
    after: NotificationPosition | null;
  },
): Promise<{ items: Notification[]; next: NotificationPosition | null }> {
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Notification & { at: string }>(
      `SELECT n.id,
              CASE WHEN d.tasks IS NULL OR n.event = ANY (d.events) THEN n.event ELSE d.events[1] END AS event,
              COALESCE(d.events, n.events) AS events, COALESCE(d.tasks, (al.alert ->> 'open')::int, n.count) AS count,
              CASE WHEN n.comment_id IS NOT NULL THEN ${entryActor("c")}
                   WHEN n.audit_series IS NOT NULL THEN ${ALERT_ACTOR}
                   WHEN n.inspection_event_id IS NOT NULL AND n.actor_id IS NULL THEN NULL
                   WHEN COALESCE(n.public_domain_id, n.public_app_id, n.agent_id) IS NOT NULL THEN NULL
                   WHEN n.event IN ('deadline_near', 'deadline_overdue', 'token_expiry', 'page_review') THEN NULL
                   WHEN n.base_comment_id IS NOT NULL THEN ${entryActor("bc")}
                   WHEN n.knows THEN ${entryActor("n", "actor_id")} END AS actor,
              COALESCE(n.workspace_id, t.workspace_id, p.workspace_id, g.workspace_id, b.workspace_id, cc.workspace_id) AS "workspaceId",
              g.id AS "projectId", g.name AS "projectName",
              COALESCE(CASE WHEN pl.kind = 'teamspace' THEN pl.id END, ps.teamspace_id) AS "teamspaceId",
              CASE WHEN pd.id IS NOT NULL THEN json_build_object('hostname', pd.hostname) END AS domain,
              CASE WHEN pa.id IS NOT NULL THEN json_build_object('id', pa.id, 'name', pa.name, 'baseId', pa.base_id) END AS "publicApp",
              CASE WHEN wa.id IS NOT NULL THEN json_build_object('id', wa.id, 'name', wa.name) END AS "workspaceAgent",
              CASE WHEN pl.kind = 'personal' THEN pl.id END AS "personalId",
              t.id AS "taskId", t.title AS "taskTitle",
              ${shortIdSql("t.id")} AS "taskShortId", d.deadlines, p.id AS "pageId", p.title AS "pageTitle",
              e.id AS "baseEntryId", app.base_entry_name(f.id, f.type, e.doc, f.conversion_id, e.converted) #>> '{}' AS "baseEntryName",
              e.table_id AS "baseTableId", b.id AS "baseId", b.name AS "baseName",
              COALESCE(n.comment_id, n.base_comment_id) AS "commentId", n.block_id AS "blockId", ${utcDate("n.created_at")} AS "createdOn",
              CASE WHEN ie.id IS NOT NULL THEN json_build_object('id', i.id, 'kind', ie.kind,
                'memberName', CASE WHEN COALESCE(ie.member_id, i.member_id) <> n.account_id THEN COALESCE(
                  (SELECT u.name FROM auth_user u WHERE u.id = COALESCE(ie.member_id, i.member_id)),
                  'Gelöschtes Konto') END,
                'own', COALESCE(i.account_id = n.account_id, false), 'reason', i.reason,
                'openedAt', ${instant("i.opened_at")}, 'endsAt', ${instant("i.ends_at")},
                'closedAt', ${instant("i.closed_at")}, 'rule', ie.rule, 'value', ie.new_value,
                'appliesAt', ${instant("ie.applies_at")}) END AS inspection,
              CASE WHEN n.event IN ('workspace_deleted', 'workspace_restored') THEN json_build_object(
                'name', COALESCE(dw.name, w.name),
                'restorableUntil', CASE WHEN dw.restorable THEN ${instant("dw.deleted_until")} END) END AS workspace,
              al.alert,
              CASE WHEN cc.id IS NOT NULL THEN json_build_object('channelId', cc.id, 'kind', cc.kind,
                'channelName', COALESCE(cc.name, (SELECT u.name FROM chat_direct_member cd JOIN auth_user u ON u.id = cd.other_id
                                                   WHERE cd.channel_id = cc.id AND cd.user_id = n.account_id), app.agent_chat_name(cc.id)),
                'threadId', n.chat_thread_id, 'messageId', n.chat_message_id) END AS chat,
              CASE WHEN tk.id IS NOT NULL THEN json_build_object('id', tk.id, 'name', tk.label,
                'expiresAt', ${instant("n.token_expires_at")},
                'workspaceAgent', CASE WHEN ta.id IS NOT NULL THEN
                  json_build_object('name', ta.name, 'workspaceId', ta.workspace_id) END) END AS "apiToken",
              CASE WHEN n.review_page_id IS NOT NULL THEN json_build_object('kind', n.review_kind,
                'dueOn', to_char(n.review_due_on, 'YYYY-MM-DD'), 'standsIn', n.review_stands_in,
                'isOpen', EXISTS (SELECT 1 FROM page_review r
                                   WHERE r.page_id = n.review_page_id AND r.due_on = n.review_due_on)) END AS review,
              CASE WHEN n.knows THEN ${instant("n.created_at")} END AS "createdAt",
              ${instant("n.read_at")} AS "readAt", ${micros("n.shown_at")}::text AS at
         FROM (SELECT * FROM (
                 SELECT n.*, ${KNOWS} AS knows, ${SHOWN_AT} AS shown_at FROM notification n
                  WHERE n.account_id = $4 ${input.id ? "AND n.id = $5" : "AND n.in_app"}
                        ${input.unread ? "AND n.read_at IS NULL" : ""}) n
                WHERE $1::bigint IS NULL OR (n.shown_at, n.id) <
                        (timestamptz 'epoch' + $1::bigint * interval '1 microsecond', $2::uuid)
                ORDER BY n.shown_at DESC, n.id DESC
                LIMIT $3) n
         LEFT JOIN LATERAL (
           SELECT count(DISTINCT x.id)::int AS tasks, min(x.id::text)::uuid AS first_task,
                  array_agg(DISTINCT CASE WHEN nt.kind = 'overdue' THEN 'deadline_overdue'
                                          ELSE 'deadline_near' END) AS events,
                  to_json((array_agg(json_build_object('taskId', x.id, 'shortId', ${shortIdSql("x.id")},
                                                       'title', x.title, 'kind', nt.kind)
                                     ORDER BY x.title, x.id))[1:100]) AS deadlines
             FROM notification_task nt JOIN task x ON x.id = nt.task_id AND x.deleted_at IS NULL
            WHERE nt.notification_id = n.id
           HAVING count(*) > 0) d ON n.workspace_id IS NOT NULL
         LEFT JOIN LATERAL (SELECT app.audit_notice(n.audit_series) AS alert OFFSET 0) al ON n.audit_series IS NOT NULL
         LEFT JOIN chat_channel cc ON cc.id = n.chat_channel_id
         LEFT JOIN api_token tk ON tk.id = n.api_token_id
         LEFT JOIN agent ta ON ta.id = tk.agent_id AND ta.workspace_id IS NOT NULL
         LEFT JOIN task t ON t.id = COALESCE(n.task_id, CASE WHEN d.tasks = 1 THEN d.first_task END)
         LEFT JOIN workspace w ON w.id = n.workspace_id
         LEFT JOIN app.own_deleted_workspaces() dw ON dw.id = n.workspace_id
         LEFT JOIN task_comment c ON c.id = n.comment_id
         LEFT JOIN inspection_event ie ON ie.id = n.inspection_event_id
         LEFT JOIN inspection i ON i.id = ie.inspection_id
         LEFT JOIN public_domain pd ON pd.id = n.public_domain_id
         LEFT JOIN public_share ps ON ps.id = pd.share_id
         LEFT JOIN base_app pa ON pa.id = n.public_app_id
         LEFT JOIN agent wa ON wa.id = n.agent_id
         LEFT JOIN base_comment bc ON bc.id = n.base_comment_id
         LEFT JOIN base_entry e ON e.id = n.base_entry_id
         LEFT JOIN base b ON b.id = e.base_id
         LEFT JOIN LATERAL (
           SELECT bf.id, bf.type, bf.conversion_id FROM base_field bf WHERE bf.table_id = e.table_id
            ORDER BY bf.position, bf.id LIMIT 1) f ON true
         LEFT JOIN page p ON p.id = COALESCE(n.page_id, n.review_page_id)
         LEFT JOIN place pl ON pl.id = p.place_id
         LEFT JOIN project g ON g.id = COALESCE(n.project_id, p.place_id,
           (SELECT tp.project_id FROM task_project tp WHERE tp.task_id = t.id ORDER BY tp.project_id LIMIT 1))
        ORDER BY n.shown_at DESC, n.id DESC`,
      [
        input.after?.at ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        actor.accountId,
        ...(input.id ? [input.id] : []),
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

/** One notification, also one that the app does not list. Null when it does not exist for the actor. */
export async function getNotification(
  actor: Actor,
  id: string,
): Promise<Notification | null> {
  if (!UUID.test(id)) return null;
  const page = await listNotifications(actor, { id, limit: 1, after: null });
  return page.items[0] ?? null;
}

/** How many notifications of the actor are unread, at most MAX_UNREAD_COUNT. */
export function countUnreadNotifications(actor: Actor): Promise<number> {
  return withActingAccount(actor, async (client) => {
    const result = await client.query<{ unread: number }>(
      `SELECT count(*)::int AS unread
         FROM (SELECT 1 FROM notification
                WHERE account_id = $1 AND in_app AND read_at IS NULL LIMIT $2) n`,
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
        "SELECT 1 FROM notification WHERE id = $1 AND in_app",
        [upTo],
      );
      if (!newest.rowCount) return null;
    }
    const read = await client.query(
      `UPDATE notification n SET read_at = now()
        WHERE n.account_id = $2 AND n.in_app AND n.read_at IS NULL
          AND ($1::uuid IS NULL OR (${SHOWN_AT}, n.id) <=
                (SELECT ${SHOWN_AT}, n.id FROM notification n WHERE n.id = $1))`,
      [upTo, actor.accountId],
    );
    return read.rowCount ?? 0;
  });
}

/**
 * Takes a notification out of the app. It stays as a row without the app, read, so that it is left out
 * of the list and all numbers and nothing is sent. False when it does not exist for the actor.
 */
export async function removeNotification(
  actor: Actor,
  notificationId: string,
): Promise<boolean> {
  if (!UUID.test(notificationId)) return false;
  return withActingAccount(actor, async (client) => {
    const removed = await client.query(
      `UPDATE notification SET in_app = false, read_at = COALESCE(read_at, now()) WHERE id = $1`,
      [notificationId],
    );
    return removed.rowCount === 1;
  });
}

const UNIQUE_VIOLATION = "23505";

/**
 * True: the `wanted` update was made. False: only `otherwise`, it stays read, as there is a newer
 * unread one about the same, of which there is at most one. Null when it does not exist for the actor.
 */
async function updateUnread(
  actor: Actor,
  id: string,
  wanted: string,
  otherwise: string,
): Promise<boolean | null> {
  if (!UUID.test(id)) return null;
  const update = (set: string) =>
    withActingAccount(actor, async (client) => {
      const result = await client.query(
        `UPDATE notification SET ${set} WHERE id = $1`,
        [id],
      );
      return result.rowCount === 1;
    });
  try {
    return (await update(wanted)) ? true : null;
  } catch (error) {
    if ((error as { code?: string }).code !== UNIQUE_VIOLATION) throw error;
    return (await update(otherwise)) ? false : null;
  }
}

/** See updateUnread for the answer. */
export function markNotificationUnread(actor: Actor, notificationId: string) {
  return updateUnread(
    actor,
    notificationId,
    "read_at = NULL",
    "read_at = read_at",
  );
}

/** Takes back removeNotification, unread again if it was. See updateUnread for the answer. */
export function restoreNotification(
  actor: Actor,
  notificationId: string,
  unread: boolean,
) {
  // Of the chat only a mention is ever in the list.
  const shown = "in_app = (chat_channel_id IS NULL OR event = 'chat_mention')";
  return updateUnread(
    actor,
    notificationId,
    unread ? `${shown}, read_at = NULL` : shown,
    shown,
  );
}

/** Tells of an event that was noticed, see app.queue_notification. For the worker. */
export async function deliverNotification(payload: unknown): Promise<void> {
  const { event, baseEntryId } = payload as Record<string, string | undefined>;
  const deliver = !baseEntryId
    ? "app.deliver_notification"
    : event === "automation"
      ? "app.deliver_entry_automation"
      : "app.deliver_entry_comment";
  await query(`SELECT ${deliver}($1::jsonb)`, [JSON.stringify(payload)]);
}

/**
 * Deletes notifications older than NOTIFICATION_DAYS, read or not, those of a day in UTC together. For
 * the worker.
 */
export async function deleteExpiredNotifications(): Promise<void> {
  await query(
    `DELETE FROM notification
      WHERE created_at < date_trunc('day', now(), 'UTC') - make_interval(days => $1)`,
    [NOTIFICATION_DAYS],
  );
}
