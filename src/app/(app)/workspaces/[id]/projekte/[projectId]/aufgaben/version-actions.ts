"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { restoreVersion } from "@/lib/tasks";
import type { CommentTarget } from "./comment-actions";
import { loadTaskForm } from "./data";
import {
  versionsPage,
  versionView,
  type VersionView,
} from "./detail/version-data";
import { SIGNED_OUT } from "./task-request";

const GONE = "Die Aufgabe gibt es hier nicht mehr. Lade die Seite neu.";
const NO_VERSION =
  "Diese Fassung gibt es bei dieser Aufgabe nicht. Wähle eine aus der Liste.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";

export type VersionsAnswer = {
  message?: { tone: "info" | "error"; text: string };
  /** The newest part of the list; absent when nothing may be shown. */
  list?: NonNullable<Awaited<ReturnType<typeof versionsPage>>>;
  chosen?: VersionView;
  /** Of the task when the chosen version was shown. */
  taskVersion?: number;
} | null;

const refused = (text: string): VersionsAnswer => ({
  message: { tone: "error", text },
});

const numberOf = (text: string | undefined) =>
  /^[1-9]\d{0,8}$/.test(text ?? "") ? Number(text) : null;

/** The task of the open sheet, only if it is one of its project and the account sees it. */
async function openTask({ workspaceId, projectId, taskId }: CommentTarget) {
  const actor = await getSessionActor(await headers());
  if (!actor) return { message: SIGNED_OUT };
  const data = await loadTaskForm(actor, workspaceId, projectId, taskId);
  if (!data?.task) return { message: GONE };
  return { actor, task: data.task, canEdit: data.canEdit };
}

/**
 * Everything the panel of the versions does. `do` is open, close, show:<number>:<against> or
 * restore:<number>.
 */
export async function versionsAction(
  _previous: VersionsAnswer,
  form: FormData,
): Promise<VersionsAnswer> {
  const field = (name: string) => String(form.get(name) ?? "");
  const [intent, asked, against] = field("do").split(":");
  if (intent === "close") return null;
  const request = await openTask({
    workspaceId: field("workspaceId"),
    projectId: field("projectId"),
    taskId: field("taskId"),
  });
  if (!request.actor) return refused(request.message);
  const { actor, canEdit } = request;
  let { task } = request;
  let message: NonNullable<VersionsAnswer>["message"];
  const number = numberOf(asked);

  if (intent === "restore") {
    if (!canEdit) return refused(FORBIDDEN);
    if (number === null) return refused(NO_VERSION);
    const result = await restoreVersion(
      actor,
      task.id,
      number,
      numberOf(field("taskVersion")) ?? 0,
    );
    switch (result.status) {
      case "changed":
        task = result.task;
        message = {
          tone: "info",
          text: "Die Fassung ist wiederhergestellt. Status und Felder bleiben wie sie sind.",
        };
        break;
      case "version_conflict":
        message = {
          tone: "error",
          text: "Die Aufgabe wurde inzwischen geändert. Nichts wurde überschrieben. Vergleiche mit dem aktuellen Stand und stelle dann erneut wieder her.",
        };
        break;
      case "forbidden":
        return refused(FORBIDDEN);
      case "not_found":
        return refused(NO_VERSION);
      default:
        return refused(
          "Diese Fassung lässt sich nicht wiederherstellen. Nichts wurde geändert.",
        );
    }
    refresh();
  }

  // Read before the chosen version, so that a change in between is found as a conflict.
  const list = await versionsPage(actor, task.id, null);
  if (!list) return refused(FORBIDDEN);
  if (intent === "open") return { list };
  const chosen =
    number === null
      ? null
      : await versionView(
          actor,
          task.id,
          number,
          against === "previous" ? "previous" : "current",
        );
  if (!chosen) return { list, ...refused(NO_VERSION) };
  return { list, chosen, taskVersion: task.version, message };
}

/** The versions before the one with the number `after`; null when they cannot be read. */
export async function olderVersionsOfTaskAction(
  target: CommentTarget,
  after: string,
) {
  const number = numberOf(String(after));
  if (number === null) return null;
  const request = await openTask(target);
  return request.actor
    ? versionsPage(request.actor, request.task.id, number)
    : null;
}
