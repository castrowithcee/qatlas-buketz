import type { ActorRef } from "@/app/_ui/actor";
import type { ObjectSymbol } from "@/app/_ui/symbol";
import type { WatchTarget } from "@/app/_ui/watch";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { listMutableAuditAlerts } from "@/lib/audit/alerts";
import type { Actor } from "@/lib/auth/actor";
import {
  listNotifications,
  type Notification,
  type NotificationPosition,
} from "@/lib/notifications";
import {
  DEADLINE_LABELS,
  EVENT_LABELS,
  isReadWithComment,
  notificationTarget,
  notificationText,
} from "@/lib/notifications/text";
import { listCheckablePages } from "@/lib/pages";
import { readSymbolsOf } from "@/lib/symbols/read";

const PAGE = 20;

export type NotificationItem = {
  id: string;
  /** Null when the account may not know who it was. */
  actor: ActorRef | null;
  text: string;
  /** Of the task it is about. */
  taskShortId: string | null;
  /** Of the page it is about, for its symbol. */
  page: { id: string; symbol: ObjectSymbol | null } | null;
  /** Where it happened, or what it is about. */
  projectId: string | null;
  /** Where it happened, if it names one. */
  project: string | null;
  /** What it tells of one by one, empty when there is nothing to unfold. */
  parts: { shortId?: string; text: string }[];
  /** The day in the zone of the account, only that of UTC when it may not know the time. */
  day: string;
  /** The time in that zone, null like the actor. */
  clock: string | null;
  dateTime: string;
  href: string;
  /** Marked as read when it is opened. A mention in a comment is once that is shown. */
  readOnOpen: boolean;
  read: boolean;
  deadline: boolean;
  /** Set for much deleted, moved or exported in a short time: it has a sign of its own. */
  massAction?: true;
  /** Set when the reader may turn off the notifications of this kind of action for the token. */
  mute?: { workspaceId: string; alertId: string };
  /** Set while the day that was told still counts and the account may change the page. */
  review?: { pageId: string; dueOn: string; days: number | null };
  /** What to watch or mute, null when it is about several tasks. */
  watch: WatchTarget | null;
};

/** As YYYY-MM-DD. */
export const dayIn = (timeZone: string, instant: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);

function partsOf(item: Notification): NotificationItem["parts"] {
  if (item.count < 2) return [];
  if (item.deadlines) {
    return item.deadlines.map(({ shortId, title, kind }) => ({
      shortId,
      text: `${DEADLINE_LABELS[kind]}: „${title}“`,
    }));
  }
  return item.events.flatMap((event) =>
    event in EVENT_LABELS
      ? [{ text: EVENT_LABELS[event as keyof typeof EVENT_LABELS] }]
      : [],
  );
}

function watchOf(item: Notification): NotificationItem["watch"] {
  if (item.baseEntryId) return { kind: "base_entry", id: item.baseEntryId };
  if (item.pageId) return { kind: "page", id: item.pageId };
  if (item.taskId) return { kind: "task", id: item.taskId };
  if (item.deadlines || !item.projectId) return null;
  return { kind: "project", id: item.projectId };
}

/** What the page shows of a notification. */
export const toItem = (
  item: Notification,
  timeZone: string,
  symbolOf: (id: string) => ObjectSymbol | null = () => null,
  checkable: ReadonlyMap<string, number | null> = new Map(),
): NotificationItem => {
  const at = item.createdAt ? new Date(item.createdAt) : null;
  return {
    id: item.id,
    actor: item.actor,
    text: notificationText(item, timeZone),
    taskShortId: item.taskShortId,
    page: item.pageId
      ? { id: item.pageId, symbol: symbolOf(item.pageId) }
      : null,
    projectId: item.projectId,
    project: item.taskId || item.pageId ? item.projectName : null,
    parts: partsOf(item),
    day: at ? dayIn(timeZone, at) : item.createdOn,
    clock:
      at &&
      new Intl.DateTimeFormat("de-DE", {
        timeZone,
        hour: "2-digit",
        minute: "2-digit",
      }).format(at),
    dateTime: item.createdAt ?? item.createdOn,
    href: notificationTarget(item),
    readOnOpen: !isReadWithComment(item),
    read: item.readAt !== null,
    deadline: item.deadlines !== null,
    ...(item.alert && { massAction: true as const }),
    ...(item.review?.isOpen &&
      item.pageId &&
      checkable.has(item.pageId) && {
        review: {
          pageId: item.pageId,
          dueOn: item.review.dueOn,
          days: checkable.get(item.pageId)!,
        },
      }),
    watch: watchOf(item),
  };
};

/** The alerts of tokens among these whose token the actor can mute. */
async function mutableAlerts(actor: Actor, items: Notification[]) {
  const byWorkspace = new Map<string, string[]>();
  for (const { workspaceId, alert } of items) {
    if (!workspaceId || alert?.actor.type !== "token") continue;
    byWorkspace.set(workspaceId, [
      ...(byWorkspace.get(workspaceId) ?? []),
      alert.id,
    ]);
  }
  const found = await Promise.all(
    [...byWorkspace].map(([workspaceId, ids]) =>
      listMutableAuditAlerts(actor, workspaceId, ids),
    ),
  );
  return new Set(found.flatMap((ids) => [...ids]));
}

/** A page of the notifications, the newest first. */
export async function notificationPage(
  actor: Actor,
  after: NotificationPosition | null,
  unread = false,
) {
  const [page, timeZone] = await Promise.all([
    listNotifications(actor, { limit: PAGE, after, unread }),
    getTimeZone(actor),
  ]);
  const [symbolOf, checkable, mutable] = await Promise.all([
    readSymbolsOf(
      actor,
      page.items.flatMap(({ pageId }) => pageId ?? []),
    ),
    listCheckablePages(
      actor,
      page.items.flatMap(({ pageId, review }) =>
        review?.isOpen && pageId ? [pageId] : [],
      ),
    ),
    mutableAlerts(actor, page.items),
  ]);
  return {
    items: page.items.map((item) => {
      const shown = toItem(item, timeZone, symbolOf, checkable);
      return item.alert && mutable.has(item.alert.id)
        ? {
            ...shown,
            mute: { workspaceId: item.workspaceId!, alertId: item.alert.id },
          }
        : shown;
    }),
    next: page.next ? `${page.next.at}_${page.next.id}` : null,
    today: dayIn(timeZone, new Date()),
  };
}
