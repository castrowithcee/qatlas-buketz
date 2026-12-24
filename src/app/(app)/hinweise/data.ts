import type { ActorRef } from "@/app/_ui/actor";
import type { Actor } from "@/lib/auth/actor";
import {
  commentPath,
  myTasksPath,
  pagePath,
  projectPath,
  taskPath,
} from "@/lib/auth/routes";
import {
  listNotifications,
  type Notification,
  type NotificationEvent,
  type NotificationPosition,
} from "@/lib/notifications";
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

const LABELS: Record<
  Exclude<NotificationEvent, "mention" | "deadline_near" | "deadline_overdue">,
  string
> = {
  assignment: "Dir zugewiesen",
  comment: "Neuer Kommentar",
  status: "Status geändert",
  new_task: "Neue Aufgabe",
  page_change: "Seite geändert",
};
const DEADLINE_LABELS = {
  tomorrow: "Morgen fällig",
  hour: "In einer Stunde fällig",
  overdue: "Deadline überschritten",
};
/** How many titles one notification names. */
const TITLES = 3;

function deadlineText(
  deadlines: NonNullable<Notification["deadlines"]>,
  count: number,
): string {
  return Object.entries(DEADLINE_LABELS)
    .flatMap(([kind, label]) => {
      const titles = deadlines
        .filter((entry) => entry.kind === kind)
        .map((entry) => `„${entry.title}“`);
      if (titles.length === 0) return [];
      const more = titles.length - TITLES;
      const rest = more > 0 ? ` und ${more} weitere` : "";
      return [`${label}: ${titles.slice(0, TITLES).join(", ")}${rest}`];
    })
    .join(". ")
    .concat(count > 1 ? ` (${count} Aufgaben)` : "");
}

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeZone: "UTC",
});

function textOf(item: Notification): string {
  if (item.event === "mention") {
    const title = item.taskTitle ?? item.pageTitle;
    return item.actor
      ? `hat dich in „${title}“ erwähnt`
      : `Du wurdest in „${title}“ erwähnt`;
  }
  if (item.deadlines) return deadlineText(item.deadlines, item.count);
  const what = item.events
    .flatMap((event) =>
      event in LABELS ? [LABELS[event as keyof typeof LABELS]] : [],
    )
    .join(", ");
  const often = item.count > 1 ? ` (${item.count} Ereignisse)` : "";
  const title = item.taskTitle ?? item.pageTitle;
  // The project stands for its tasks here.
  return title === null
    ? `Aufgaben im Projekt „${item.projectName}“: ${what}${often}`
    : `${what}${often}: „${title}“`;
}

function hrefOf(item: Notification): string {
  const { workspaceId, projectId, teamspaceId, personalId, taskId, pageId } =
    item;
  if (pageId) {
    const place = projectId
      ? ({ kind: "project", id: projectId } as const)
      : teamspaceId
        ? ({ kind: "teamspace", id: teamspaceId } as const)
        : ({ kind: "personal", id: personalId! } as const);
    const path = pagePath(workspaceId, place, pageId);
    return item.blockId ? `${path}#block-${item.blockId}` : path;
  }
  // Several deadlines.
  if (!taskId && item.deadlines) return myTasksPath(workspaceId);
  if (!taskId) return projectPath(workspaceId, projectId!);
  if (item.commentId) {
    return `${commentPath(workspaceId, projectId!, taskId, item.commentId)}&hinweis=${item.id}`;
  }
  const path = taskPath(workspaceId, projectId!, taskId);
  return item.event === "mention" ? `${path}#beschreibung` : path;
}

/** What the page shows of a notification. */
export const toItem = (item: Notification): NotificationItem => ({
  id: item.id,
  actor: item.actor,
  text: textOf(item),
  dateTime: item.createdAt ?? item.createdOn,
  time: item.createdAt
    ? entryTime(item.createdAt)
    : day.format(new Date(item.createdOn)),
  href: hrefOf(item),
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
