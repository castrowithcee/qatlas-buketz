import {
  baseAppsPath,
  baseCommentPath,
  baseEntryPath,
  commentPath,
  HOME_PATH,
  inspectionPath,
  LAST_COMMENT,
  myTasksPath,
  NOTIFICATION_PARAM,
  ownInspectionsPath,
  pagePath,
  personalAreasPath,
  projectPath,
  taskPath,
  workspaceProjectsPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { DEFAULT_TIME_ZONE } from "@/lib/accounts/time-zone-rules";
import type { NotifiedInspection, Notification } from "./index";
import type { InspectionRule } from "@/lib/inspection/rules";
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

const RULE_TEXTS: Record<InspectionRule, (value: string) => string> = {
  access: () =>
    "Der Zugriff auf persönliche Bereiche ist mit Begründung möglich",
  second_person: () =>
    "Für den Zugriff auf persönliche Bereiche braucht es keine zweite Person mehr",
  notify: () =>
    "Mitglieder erfahren von einem Zugriff auf ihren persönlichen Bereich erst nach dem Ende",
  keep_months: (months) =>
    `Das Protokoll der Zugriffe auf persönliche Bereiche bleibt nur noch ${months} Monate erhalten`,
};

const dayOf = (at: string, timeZone: string) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone }).format(
    new Date(at),
  );

/** Follows the name of who acted. */
function workspaceText(
  { event, actor }: Notification,
  { name, restorableUntil }: NonNullable<Notification["workspace"]>,
  timeZone: string,
): string {
  if (event === "workspace_restored") {
    return actor
      ? `hat den Workspace „${name}“ zurückgeholt`
      : `Der Workspace „${name}“ wurde zurückgeholt`;
  }
  const deleted = actor
    ? `hat den Workspace „${name}“ gelöscht`
    : `Der Workspace „${name}“ wurde gelöscht`;
  return restorableUntil
    ? `${deleted}. Bis zum ${dayOf(restorableUntil, timeZone)} kann ihn jeder Owner zurückholen`
    : deleted;
}

/** Follows the name of who acted, if there is one. */
function inspectionText(
  item: NotifiedInspection,
  named: boolean,
  timeZone: string,
): string {
  const day = (at: string) => dayOf(at, timeZone);
  if (item.kind === "deletion_announced") {
    return `Der persönliche Bereich von ${item.memberName} wird am ${day(item.appliesAt!)} endgültig gelöscht`;
  }
  if (item.rule) {
    if (item.kind === "rule_kept") {
      return "nimmt zurück, was für den Zugriff auf persönliche Bereiche angekündigt war";
    }
    const change = `Ab ${day(item.appliesAt!)}: ${RULE_TEXTS[item.rule](item.value ?? "")}`;
    return named ? `lockert eine Regel des Workspace. ${change}` : change;
  }
  const area =
    item.memberName === null
      ? "deinen persönlichen Bereich"
      : `den persönlichen Bereich von ${item.memberName}`;
  if (item.kind === "approved") return `stimmt dem Zugriff auf ${area} zu`;
  if (item.kind === "declined") return `lehnt den Zugriff auf ${area} ab`;
  const reason = item.reason ? `. Begründung: „${item.reason}“` : "";
  const until = item.endsAt ? `bis ${day(item.endsAt)}` : "bis auf Widerruf";
  if (item.kind === "requested") {
    return `bittet um Zustimmung zum Zugriff auf ${area}, ${until}${reason}`;
  }
  if (item.own) {
    return `Dein Zugriff auf ${area} läuft noch, ${until}. Beende ihn, wenn du ihn nicht mehr brauchst`;
  }
  return item.closedAt
    ? `hatte Zugriff auf ${area}, vom ${day(item.openedAt!)} bis zum ${day(item.closedAt)}${reason}`
    : `hat Zugriff auf ${area}, seit ${day(item.openedAt!)}, ${until}${reason}`;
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
export function notificationText(
  item: Notification,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  if (item.domain) {
    const { hostname } = item.domain;
    return item.event === "domain_ended"
      ? `${hostname} wird nicht mehr ausgeliefert, weil der DNS-Nachweis fehlt`
      : `Der DNS-Nachweis für ${hostname} fehlt. Die Domain wird noch sieben Tage ausgeliefert`;
  }
  if (item.publicApp) {
    return `Die öffentliche App „${item.publicApp.name}“ nimmt heute bald keine Einträge mehr an, weil die Tagesgrenze fast erreicht ist`;
  }
  if (item.inspection) {
    return inspectionText(item.inspection, item.actor !== null, timeZone);
  }
  if (item.workspace) return workspaceText(item, item.workspace, timeZone);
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

function inspectionTarget(
  workspaceId: string,
  { id, kind, memberName, own, closedAt }: NotifiedInspection,
): string {
  if (kind === "deletion_announced") return personalAreasPath(workspaceId);
  // The rules and who looked into the own area stand on one page.
  if (!id || memberName === null) return ownInspectionsPath(workspaceId);
  const isOpen = kind === "opened" || kind === "approved";
  return own && isOpen && !closedAt
    ? inspectionPath(workspaceId, id)
    : personalAreasPath(workspaceId);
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
  if (item.domain) return teamspacePath(workspaceId, teamspaceId!);
  if (item.publicApp) return baseAppsPath(workspaceId, item.publicApp.baseId);
  if (item.inspection) return inspectionTarget(workspaceId, item.inspection);
  // Nothing of a deleted one opens.
  if (item.event === "workspace_deleted") return HOME_PATH;
  if (item.workspace) return workspaceProjectsPath(workspaceId);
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
