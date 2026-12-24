import type { ActorRef } from "@/app/_ui/actor";
import type { ObjectSymbol, SignKind } from "@/app/_ui/symbol";
import type { Actor } from "@/lib/auth/actor";
import {
  listNotifications,
  type Notification,
  type NotificationPosition,
} from "@/lib/notifications";
import { notificationTarget, notificationText } from "@/lib/notifications/text";
import { readSymbolsOf } from "@/lib/symbols/read";
import { entryTime } from "../workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";

const PAGE = 20;

export type NotificationItem = {
  id: string;
  /** Null when the account may not know who it was. */
  actor: ActorRef | null;
  text: string;
  /** The page or project it is about, for its symbol. A task has none, its project stands for it. */
  about: { kind: SignKind; id: string; symbol: ObjectSymbol | null } | null;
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
export const toItem = (
  item: Notification,
  symbolOf: (id: string) => ObjectSymbol | null = () => null,
): NotificationItem => ({
  id: item.id,
  actor: item.actor,
  text: notificationText(item),
  about: item.pageId
    ? { kind: "page", id: item.pageId, symbol: symbolOf(item.pageId) }
    : item.projectId
      ? { kind: "project", id: item.projectId, symbol: null }
      : null,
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
  const symbolOf = await readSymbolsOf(
    actor,
    page.items.flatMap(({ pageId }) => pageId ?? []),
  );
  return {
    items: page.items.map((item) => toItem(item, symbolOf)),
    next: page.next ? `${page.next.at}_${page.next.id}` : null,
  };
}
