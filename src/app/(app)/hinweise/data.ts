import type { ActorRef } from "@/app/_ui/actor";
import type { Actor } from "@/lib/auth/actor";
import {
  listNotifications,
  type Notification,
  type NotificationPosition,
} from "@/lib/notifications";
import { notificationTarget, notificationText } from "@/lib/notifications/text";
import { entryTime } from "../workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";

const PAGE = 20;

export type NotificationItem = {
  id: string;
  /** Null when the account may not know who it was. */
  actor: ActorRef | null;
  text: string;
  /** Only the day when the account may not know the time. */
  dateTime: string;
  time: string;
  href: string;
  /** Marked as read when it is opened. A mention in a comment is once that is shown. */
  readOnOpen: boolean;
  read: boolean;
};

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeZone: "UTC",
});

/** What the page shows of a notification. */
export const toItem = (item: Notification): NotificationItem => ({
  id: item.id,
  actor: item.actor,
  text: notificationText(item),
  dateTime: item.createdAt ?? item.createdOn,
  time: item.createdAt
    ? entryTime(item.createdAt)
    : day.format(new Date(item.createdOn)),
  href: notificationTarget(item),
  readOnOpen: item.commentId === null,
  read: item.readAt !== null,
});

/** A page of the notifications, the newest first. */
export async function notificationPage(
  actor: Actor,
  after: NotificationPosition | null,
) {
  const page = await listNotifications(actor, { limit: PAGE, after });
  return {
    items: page.items.map(toItem),
    next: page.next ? `${page.next.at}_${page.next.id}` : null,
  };
}
