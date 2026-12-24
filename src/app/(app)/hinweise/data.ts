import type { ActorRef } from "@/app/_ui/actor";
import type { WatchTarget } from "@/app/_ui/watch";
import { getTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import {
  listNotifications,
  type Notification,
  type NotificationPosition,
} from "@/lib/notifications";
import {
  DEADLINE_LABELS,
  EVENT_LABELS,
  notificationTarget,
  notificationText,
} from "@/lib/notifications/text";

const PAGE = 20;

export type NotificationItem = {
  id: string;
  /** Null when the account may not know who it was. */
  actor: ActorRef | null;
  text: string;
  /** Where it happened, if it names one. */
  project: string | null;
  /** What it tells of one by one, empty when there is nothing to unfold. */
  parts: string[];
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

function partsOf(item: Notification): string[] {
  if (item.count < 2) return [];
  if (item.deadlines) {
    return item.deadlines.map(
      ({ title, kind }) => `${DEADLINE_LABELS[kind]}: „${title}“`,
    );
  }
  return item.events.flatMap((event) =>
    event in EVENT_LABELS
      ? [EVENT_LABELS[event as keyof typeof EVENT_LABELS]]
      : [],
  );
}

function watchOf(item: Notification): NotificationItem["watch"] {
  if (item.pageId) return { kind: "page", id: item.pageId };
  if (item.taskId) return { kind: "task", id: item.taskId };
  if (item.deadlines || !item.projectId) return null;
  return { kind: "project", id: item.projectId };
}

/** What the page shows of a notification. */
export const toItem = (
  item: Notification,
  timeZone: string,
): NotificationItem => {
  const at = item.createdAt ? new Date(item.createdAt) : null;
  return {
    id: item.id,
    actor: item.actor,
    text: notificationText(item),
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
    readOnOpen: item.commentId === null,
    read: item.readAt !== null,
    deadline: item.deadlines !== null,
    watch: watchOf(item),
  };
};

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
  return {
    items: page.items.map((item) => toItem(item, timeZone)),
    next: page.next ? `${page.next.at}_${page.next.id}` : null,
    today: dayIn(timeZone, new Date()),
  };
}
