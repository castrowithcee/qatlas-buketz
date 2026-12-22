"use server";

import { refresh } from "next/cache";
import {
  createSubtask,
  getTaskView,
  setTaskParent,
  type SetParentResult,
} from "@/lib/tasks";
import { isTaskId } from "./detail/task-id";
import { incompleteMessage } from "./incomplete";
import { GONE, SIGNED_OUT, sessionActor, taskOf, text } from "./task-request";

export type AddSubtaskAnswer =
  | { status: "added"; taskId: string; title: string }
  | { status: "refused"; title: string; message: string };
export type ParentAnswer =
  { status: "done" } | { status: "refused"; message: string };

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const PARENT_GONE =
  "Die gewählte Aufgabe gibt es nicht mehr oder du siehst sie nicht. Suche erneut.";

const PARENT_REFUSED: Record<
  Exclude<SetParentResult["status"], "changed">,
  string
> = {
  not_found: GONE,
  forbidden: FORBIDDEN,
  parent_not_found: PARENT_GONE,
  parent_forbidden:
    "Dafür musst du auch die gewählte Hauptaufgabe bearbeiten dürfen.",
  other_workspace:
    "Die Aufgaben gehören zu verschiedenen Workspaces. Wähle eine andere Aufgabe.",
  cycle:
    "Das ergäbe einen Kreis: Die gewählte Aufgabe ist diese selbst oder liegt darunter. Wähle eine andere.",
  version_conflict:
    "Die Aufgabe wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
};

export async function addSubtaskAction(
  _previous: AddSubtaskAnswer | null,
  form: FormData,
): Promise<AddSubtaskAnswer> {
  const title = text(form, "title");
  const refused = (message: string): AddSubtaskAnswer => ({
    status: "refused",
    title,
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  if (!own.canEdit) return refused(FORBIDDEN);
  const result = await createSubtask(who, own.taskId, { title });
  switch (result.status) {
    case "created":
      refresh();
      return {
        status: "added",
        taskId: result.task.id,
        title: result.task.title,
      };
    case "invalid":
      return refused(
        result.field === "title"
          ? "Der Titel fehlt oder ist zu lang."
          : "Die Unteraufgabe lässt sich so nicht anlegen.",
      );
    case "incomplete":
      return refused(
        incompleteMessage(
          result.missing,
          "Lege die Aufgabe über die Liste an und hänge sie dann hier darunter.",
        ),
      );
    case "forbidden":
      return refused(FORBIDDEN);
    case "not_found":
      return refused(GONE);
  }
}

/** Puts the task of the address under another one (intent set) or under none (intent remove). */
export async function changeParentAction(
  _previous: ParentAnswer | null,
  form: FormData,
): Promise<ParentAnswer> {
  const refused = (message: string): ParentAnswer => ({
    status: "refused",
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  if (!own.canEdit) return refused(FORBIDDEN);
  const intent = text(form, "intent");
  const parentId = intent === "remove" ? null : text(form, "parentId");
  const version = Number(text(form, "version"));
  if (
    (intent !== "set" && intent !== "remove") ||
    (parentId !== null && !isTaskId(parentId)) ||
    !Number.isInteger(version)
  ) {
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  // Only tasks of this project are offered.
  if (parentId !== null && !(await getTaskView(who, own.projectId, parentId))) {
    return refused(PARENT_GONE);
  }
  const result = await setTaskParent(who, own.taskId, parentId, version);
  if (result.status !== "changed") {
    if (result.status !== "cycle") refresh();
    return refused(PARENT_REFUSED[result.status]);
  }
  refresh();
  return { status: "done" };
}
