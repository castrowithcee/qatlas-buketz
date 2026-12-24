import {
  baseCommentPath,
  baseEntryPath,
  commentPath,
  LAST_COMMENT,
  myTasksPath,
  NOTIFICATION_PARAM,
  pagePath,
  projectPath,
  taskPath,
} from "@/lib/auth/routes";
import type { Notification } from "./index";
import type { NotificationEvent } from "./rules";

/** What a notification says and where it leads, the same in the app and on a phone. */

export const EVENT_LABELS: Record<
  Exclude<NotificationEvent, "mention" | "deadline_near" | "deadline_overdue">,
  string
> = {
  assignment: "Dir zugewiesen",
  comment: "Neuer Kommentar",
  status: "Status geändert",
  new_task: "Neue Aufgabe",
  page_change: "Seite geändert",
  automation: "Hinweis einer Regel",
};
export const DEADLINE_LABELS = {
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

/** What it is about, in quotation marks. Null when that is a project, which stands for its tasks. */
function titleOf(item: Notification): string | null {
  if (item.baseEntryId) {
    return `„${item.baseEntryName ?? "Ohne Namen"}“ (Base „${item.baseName}“)`;
  }
  const title = item.taskTitle ?? item.pageTitle;
  return title === null ? null : `„${title}“`;
}

/** Without who acted, which stands beside it. */
export function notificationText(item: Notification): string {
  const title = titleOf(item);
  if (item.event === "mention") {
    return item.actor
      ? `hat dich in ${title} erwähnt`
      : `Du wurdest in ${title} erwähnt`;
  }
  if (item.deadlines) return deadlineText(item.deadlines, item.count);
  const what = item.events
    .flatMap((event) =>
      event in EVENT_LABELS
        ? [EVENT_LABELS[event as keyof typeof EVENT_LABELS]]
        : [],
    )
    .join(", ");
  const often = item.count > 1 ? ` (${item.count} Ereignisse)` : "";
  return title === null
    ? `Aufgaben im Projekt „${item.projectName}“: ${what}${often}`
    : `${what}${often}: ${title}`;
}

/** Whether it is marked as read once its comment is shown, instead of when it is opened. */
export const isReadWithComment = (item: Notification): boolean =>
  item.commentId !== null;

function entryTarget(item: Notification): string {
  const entry = [
    item.workspaceId,
    item.baseId!,
    item.baseTableId!,
    item.baseEntryId!,
  ] as const;
  if (item.commentId) {
    return `${baseCommentPath(...entry, item.commentId)}&${NOTIFICATION_PARAM}=${item.id}`;
  }
  // It stands for all comments since it was read last, so it names none.
  return item.event === "comment"
    ? baseCommentPath(...entry, LAST_COMMENT)
    : `${baseEntryPath(...entry)}#beschreibung`;
}

/** The object it is about. */
export function notificationTarget(item: Notification): string {
  if (item.baseEntryId) return entryTarget(item);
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
    return `${commentPath(workspaceId, projectId!, taskId, item.commentId)}&${NOTIFICATION_PARAM}=${item.id}`;
  }
  const path = taskPath(workspaceId, projectId!, taskId);
  return item.event === "mention" ? `${path}#beschreibung` : path;
}
