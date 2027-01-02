"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { getTrashedBoard, restoreBoard } from "@/lib/boards";
import { restoreFiles } from "@/lib/files";
import { getTrashedPage, publicReturnOf, restorePage } from "@/lib/pages";
import {
  deleteTask,
  getTrashedTask,
  previewDeletion,
  restoreTask,
} from "@/lib/tasks";
import { loadTaskForm } from "../../aufgaben/data";
import { getTranslations } from "next-intl/server";
import { restoreWorkflow } from "@/lib/workflows/operations";
import type { CommentTarget as TaskTarget } from "../../aufgaben/comment-actions";
import { entryTime } from "../../aufgaben/detail/entry-time";
import { isTaskId } from "../../aufgaben/detail/task-id";
import {
  boardTrashPage,
  fileTrashPage,
  pageTrashPage,
  trashPage,
  workflowTrashPage,
} from "./trash-data";
import type { TrashAnswer } from "./trash-list";

const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und versuche es erneut.";
const GONE = "Die Aufgabe gibt es hier nicht mehr.";
const CHANGED =
  "Die Aufgabe wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.";

const REFUSED = {
  not_found: GONE,
  forbidden: "Dafür fehlt dir die Berechtigung.",
  other_projects:
    "Die Aufgabe gehört auch zu einem Projekt, in dem du nicht bearbeiten darfst. Du kannst sie deshalb nicht löschen.",
  subtasks_forbidden:
    "Du darfst nicht alle Unteraufgaben löschen. Hänge sie zuerst um oder bitte jemanden mit den nötigen Rechten.",
  too_many_subtasks:
    "Die Aufgabe hat zu viele Unteraufgaben, um sie auf einmal zu löschen. Lösche zuerst einen Teil davon.",
  version_conflict: CHANGED,
} as const;

const sessionActor = async () => getSessionActor(await headers());

/** The signed-in person and the task of the address, only if it is part of the project. */
async function taskOf({ workspaceId, projectId, taskId }: TaskTarget) {
  const who = await sessionActor();
  if (!who) return { message: SIGNED_OUT };
  const data = isTaskId(String(taskId))
    ? await loadTaskForm(who, workspaceId, projectId, taskId)
    : null;
  return data?.task ? { who, taskId: data.task.id } : { message: GONE };
}

type Refused = { status: "refused"; message: string };

export async function previewDeletionAction(
  target: TaskTarget,
): Promise<{ status: "ok"; subtasks: number; until: string | null } | Refused> {
  const found = await taskOf(target);
  if (!found.who) return { status: "refused", message: found.message };
  const preview = await previewDeletion(found.who, found.taskId);
  if (preview.status !== "ok") {
    return { status: "refused", message: REFUSED[preview.status] };
  }
  const { subtasks, restorableUntil } = preview;
  return {
    status: "ok",
    subtasks,
    until: restorableUntil && entryTime(restorableUntil),
  };
}

export async function deleteTaskAction(
  target: TaskTarget,
  version: number,
): Promise<{ status: "deleted"; version: number } | Refused> {
  const found = await taskOf(target);
  if (!found.who) return { status: "refused", message: found.message };
  const result = await deleteTask(found.who, found.taskId, Number(version));
  if (result.status !== "deleted") {
    if (result.status === "version_conflict") refresh();
    return { status: "refused", message: REFUSED[result.status] };
  }
  // No refresh here: the address still is the one of the deleted task. UndoNotice does it.
  return { status: "deleted", version: result.task.version };
}

export type RestoreAnswer = {
  taskId: string;
  /** The tasks that left the trash since the list was opened, to take them off it. */
  gone: string[];
} & ({ status: "restored"; title: string } | Refused);

export async function restoreTaskAction(
  previous: RestoreAnswer | null,
  form: FormData,
): Promise<RestoreAnswer> {
  const projectId = String(form.get("projectId") ?? "");
  const taskId = String(form.get("taskId") ?? "");
  const before = previous?.gone ?? [];
  const refused = (message: string, gone = before): RestoreAnswer => ({
    status: "refused",
    message,
    taskId,
    gone,
  });
  const unrestorable = () => {
    refresh();
    return refused(
      "Die Aufgabe lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, oder sie wurde bereits wiederhergestellt.",
      [...before, taskId],
    );
  };
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  if (!(await getTrashedTask(who, projectId, taskId))) return unrestorable();
  const result = await restoreTask(who, taskId, Number(form.get("version")));
  switch (result.status) {
    case "not_found":
      return unrestorable();
    case "subtasks_forbidden":
      return refused(
        "Mit der Aufgabe wurden Unteraufgaben gelöscht, die du nicht wiederherstellen darfst. Bitte jemanden mit den nötigen Rechten.",
      );
    case "too_many_subtasks":
      return refused(
        "Zu viele Unteraufgaben, um sie auf einmal wiederherzustellen.",
      );
    case "version_conflict":
      refresh();
      return refused(CHANGED);
  }
  refresh();
  return {
    status: "restored",
    title: result.task.title,
    taskId,
    // The tasks below came back with it.
    gone: [...before, taskId, ...result.subtree.affected.map(({ id }) => id)],
  };
}

/** The tasks deleted before those shown; null when they cannot be read. */
export async function olderTrashAction(projectId: string, after: string) {
  const who = await sessionActor();
  return who && trashPage(who, String(projectId), String(after));
}

export async function restorePageAction(
  previous: TrashAnswer | null,
  form: FormData,
): Promise<TrashAnswer> {
  const id = String(form.get("pageId") ?? "");
  const place = {
    kind: "project" as const,
    id: String(form.get("projectId") ?? ""),
  };
  const before = previous?.gone ?? [];
  const refused = (message: string, gone = before): TrashAnswer => ({
    status: "refused",
    message,
    id,
    gone,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const trashed = await getTrashedPage(who, place, id);
  if (trashed && !form.has("seenPublic") && (await publicReturnOf(who, id))) {
    return {
      status: "refused",
      message: `„${trashed.title}“ wird dadurch öffentlich lesbar, auch ohne Konto. Bestätige das mit „Wiederherstellen“.`,
      id,
      gone: before,
      publicly: true,
    };
  }
  const result = trashed
    ? await restorePage(who, id, Number(form.get("version")))
    : null;
  switch (result?.status) {
    case "restored":
      refresh();
      return {
        status: "restored",
        title: result.page.title,
        id,
        gone: [...before, id],
      };
    case "version_conflict":
      refresh();
      return refused(
        "Die Seite wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
      );
    case "too_many_pages":
      return refused("Zu viele Unterseiten, um sie auf einmal zurückzuholen.");
    default:
      refresh();
      return refused(
        "Die Seite lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, oder sie wurde bereits wiederhergestellt.",
        [...before, id],
      );
  }
}

/** The pages deleted before those shown; null when they cannot be read. */
export async function olderPageTrashAction(projectId: string, after: string) {
  const who = await sessionActor();
  return who && pageTrashPage(who, String(projectId), String(after));
}

export async function restoreBoardFromListAction(
  previous: TrashAnswer | null,
  form: FormData,
): Promise<TrashAnswer> {
  const id = String(form.get("boardId") ?? "");
  const place = {
    kind: "project" as const,
    id: String(form.get("projectId") ?? ""),
  };
  const before = previous?.gone ?? [];
  const refused = (message: string, gone = before): TrashAnswer => ({
    status: "refused",
    message,
    id,
    gone,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const result = (await getTrashedBoard(who, place, id))
    ? await restoreBoard(who, id, Number(form.get("version")))
    : null;
  refresh();
  if (result?.status === "restored") {
    const title = result.board.name;
    return { status: "restored", title, id, gone: [...before, id] };
  }
  return result?.status === "version_conflict"
    ? refused(
        "Das Board wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
      )
    : refused(
        "Das Board lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, oder es wurde bereits wiederhergestellt.",
        [...before, id],
      );
}

/** The boards deleted before those shown; null when they cannot be read. */
export async function olderBoardTrashAction(projectId: string, after: string) {
  const who = await sessionActor();
  return who && boardTrashPage(who, String(projectId), String(after));
}

export async function restoreWorkflowAction(
  previous: TrashAnswer | null,
  form: FormData,
): Promise<TrashAnswer> {
  const id = String(form.get("workflowId") ?? "");
  const place = {
    kind: "project" as const,
    id: String(form.get("projectId") ?? ""),
  };
  const before = previous?.gone ?? [];
  const t = await getTranslations("workflows.trash");
  const refused = (message: string, gone = before): TrashAnswer => ({
    status: "refused",
    message,
    id,
    gone,
  });
  const who = await sessionActor();
  if (!who) return refused(t("signedOut"));
  const result = await restoreWorkflow(who, place, id);
  refresh();
  switch (result.status) {
    case "restored": {
      const title = result.workflow.name || t("unnamed");
      return { status: "restored", title, id, gone: [...before, id] };
    }
    case "limit_reached":
      return refused(t("full"));
    case "button_taken":
      return refused(t("buttonTaken"));
    case "not_found":
      return refused(t("gone"), [...before, id]);
    default:
      return refused(t("refused"));
  }
}

/** The workflows deleted before those shown; null when they cannot be read. */
export async function olderWorkflowTrashAction(
  projectId: string,
  after: string,
) {
  const who = await sessionActor();
  return who && workflowTrashPage(who, String(projectId), String(after));
}

export async function restoreFileAction(
  previous: TrashAnswer | null,
  form: FormData,
): Promise<TrashAnswer> {
  const id = String(form.get("fileId") ?? "");
  const before = previous?.gone ?? [];
  const who = await sessionActor();
  if (!who) {
    return { status: "refused", message: SIGNED_OUT, id, gone: before };
  }
  const result = await restoreFiles(who, [id]);
  refresh();
  if (result.status === "restored") {
    const title = result.files[0]!.name;
    return { status: "restored", title, id, gone: [...before, id] };
  }
  return result.status === "elsewhere"
    ? {
        status: "refused",
        message: "Das hat nicht geklappt. Versuche es erneut.",
        id,
        gone: before,
      }
    : {
        status: "refused",
        message:
          "Die Datei lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, oder sie wurde bereits wiederhergestellt.",
        id,
        gone: [...before, id],
      };
}

/** The files deleted before those shown; null when they cannot be read. */
export async function olderFileTrashAction(projectId: string, after: string) {
  const who = await sessionActor();
  return who && fileTrashPage(who, String(projectId), String(after));
}
