"use server";

import { refresh } from "next/cache";
import { numberOf } from "@/app/_ui/history/items";
import type { VersionPart } from "@/app/_ui/history/version-choice";
import { restoreVersion } from "@/lib/tasks";
import type { CommentTarget } from "./comment-actions";
import { loadTaskForm } from "./data";
import { versionOptions } from "./detail/version-data";
import { GONE, sessionActor, SIGNED_OUT, taskOf } from "./task-request";

const NO_VERSION =
  "Diese Fassung gibt es bei dieser Aufgabe nicht. Wähle eine aus der Liste.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";

export type RestoreVersionAnswer = {
  tone: "info" | "error";
  text: string;
  /** Of the task as it is now, for another try. */
  taskVersion?: number;
} | null;

const refused = (text: string): RestoreVersionAnswer => ({
  tone: "error",
  text,
});

export async function restoreTaskVersionAction(
  _previous: RestoreVersionAnswer,
  form: FormData,
): Promise<RestoreVersionAnswer> {
  const actor = await sessionActor();
  if (!actor) return refused(SIGNED_OUT);
  const found = await taskOf(actor, form);
  if (!found) return refused(GONE);
  if (!found.canEdit) return refused(FORBIDDEN);
  const number = numberOf(form.get("number"));
  if (number === null) return refused(NO_VERSION);
  const result = await restoreVersion(
    actor,
    found.taskId,
    number,
    numberOf(form.get("taskVersion")) ?? 0,
  );
  switch (result.status) {
    case "changed":
      refresh();
      return {
        tone: "info",
        text: "Die Fassung ist wiederhergestellt. Status und Felder bleiben wie sie sind.",
        taskVersion: result.task.version,
      };
    case "version_conflict":
      refresh();
      return {
        tone: "error",
        text: "Die Aufgabe wurde inzwischen geändert. Nichts wurde überschrieben. Vergleiche mit dem jetzigen Stand und stelle dann erneut wieder her.",
        // Read before the attempt: a change since then is found as a conflict again.
        taskVersion: found.task.version,
      };
    case "forbidden":
      return refused(FORBIDDEN);
    case "not_found":
      return refused(NO_VERSION);
    default:
      return refused(
        "Diese Fassung lässt sich nicht wiederherstellen. Nichts wurde geändert.",
      );
  }
}

/** The versions before the one with the number `after`; null when they cannot be read. */
export async function olderVersionsOfTaskAction(
  { workspaceId, projectId, taskId }: CommentTarget,
  after: string,
): Promise<VersionPart | null> {
  const actor = await sessionActor();
  const number = numberOf(after);
  if (!actor || number === null) return null;
  const data = await loadTaskForm(actor, workspaceId, projectId, taskId);
  return data?.task ? versionOptions(actor, data.task.id, number) : null;
}
