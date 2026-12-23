import type { ActorRef } from "@/app/_ui/actor";
import type { Actor } from "@/lib/auth/actor";
import { taskPath } from "@/lib/auth/routes";
import {
  listNotifications,
  type NotificationPosition,
} from "@/lib/notifications";
import { entryTime } from "../workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";

const PAGE = 20;

export type NotificationItem = {
  id: string;
  actor: ActorRef;
  taskTitle: string;
  createdAt: string;
  time: string;
  /** The task at the comment. */
  href: string;
  read: boolean;
};

/** A page of the notifications, the newest first. */
export async function notificationPage(
  actor: Actor,
  after: NotificationPosition | null,
) {
  const page = await listNotifications(actor, { limit: PAGE, after });
  return {
    items: page.items.map((item): NotificationItem => ({
      id: item.id,
      actor: item.actor,
      taskTitle: item.taskTitle,
      createdAt: item.createdAt,
      time: entryTime(item.createdAt),
      href: `${taskPath(item.workspaceId, item.projectId, item.taskId)}?kommentar=${item.commentId}&hinweis=${item.id}`,
      read: item.readAt !== null,
    })),
    next: page.next ? `${page.next.at}_${page.next.id}` : null,
  };
}
