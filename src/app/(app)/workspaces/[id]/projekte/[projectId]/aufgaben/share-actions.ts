"use server";

import { refresh } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import type { Actor } from "@/lib/auth/actor";
import { projectPath } from "@/lib/auth/routes";
import {
  addTaskToProject,
  listShareTargets,
  previewSharing,
  removeTaskFromProject,
  type NewReader,
  type SharingRefusal,
  type SubtreeScope,
} from "@/lib/tasks";
import { isTaskId } from "./detail/task-id";
import { GONE, SIGNED_OUT, sessionActor, taskOf, text } from "./task-request";

export type Change = "add" | "remove";

export type SharePreview = {
  status: "preview";
  change: Change;
  targetId: string;
  targetName: string;
  scope: SubtreeScope;
  /** Tasks below that the change can take along; 0 offers no choice of scope. */
  subtasks: number | "many";
  version: number;
  /** What was shown, to be confirmed as such. Null: this scope cannot be confirmed. */
  seen: string | null;
  newReaders: NewReader[];
  releasesAssignee: boolean;
  personalAndTeam: boolean;
  message: string | null;
};
export type ShareAnswer =
  | SharePreview
  | { status: "done" }
  /** The task left the project of the address, the client leaves the page. */
  | { status: "left" }
  | { status: "refused"; targetId: string; message: string };

const NOT_OFFERED: Record<Change, string> = {
  add: "Dieses Projekt ist nicht mehr wählbar. Wähle ein anderes.",
  remove: "Die Aufgabe ist in diesem Projekt nicht mehr. Lade die Seite neu.",
};
const ONLY_THIS = "Wähle „Nur diese Aufgabe“";

function refusalText(refusal: SharingRefusal): string {
  switch (refusal.status) {
    case "not_found":
      return GONE;
    case "project_not_found":
      return NOT_OFFERED.remove;
    case "forbidden":
      return "Dafür fehlt dir die Berechtigung.";
    case "other_workspace":
      return "Das Projekt gehört zu einem anderen Workspace. Wähle ein anderes.";
    case "archived":
      return "Das Projekt ist archiviert. Wähle ein anderes.";
    case "last_project":
      return "Eine Aufgabe bleibt in mindestens einem Projekt. Ordne sie zuerst einem weiteren zu.";
    case "too_many_subtasks":
      return `Es sind zu viele Unteraufgaben, um sie gemeinsam zu ändern. ${ONLY_THIS}.`;
    case "subtasks_last_project":
      return `Diese Unteraufgaben wären dann in keinem Projekt mehr: ${refusal.tasks.map(({ title }) => `„${title}“`).join(", ")}. ${ONLY_THIS} oder ordne sie zuerst einem weiteren Projekt zu.`;
    case "subtasks_forbidden": {
      const named = refusal.tasks.map(({ title }) => `„${title}“`);
      if (refusal.hidden > 0) named.push(`${refusal.hidden} ohne Zugriff`);
      return `Für Unteraufgaben fehlt dir die Berechtigung: ${named.join(", ")}. ${ONLY_THIS}.`;
    }
  }
}

const isSubtaskRefusal = ({ status }: { status: string }) =>
  status === "subtasks_forbidden" ||
  status === "subtasks_last_project" ||
  status === "too_many_subtasks";

/** The name of the project, only if the change is offered for it. */
async function targetName(
  who: Actor,
  own: NonNullable<Awaited<ReturnType<typeof taskOf>>>,
  change: Change,
  targetId: string,
) {
  const offered =
    change === "add"
      ? await listShareTargets(who, own.taskId)
      : own.task.projects;
  return offered.find(({ id }) => id === targetId)?.name;
}

/**
 * Previews adding the task of the address to a project or taking it out (intent preview), and does
 * it once exactly that preview is confirmed (intent confirm).
 */
export async function shareTaskAction(
  _previous: ShareAnswer | null,
  form: FormData,
): Promise<ShareAnswer> {
  const targetId = text(form, "targetId");
  const refused = (message: string): ShareAnswer => ({
    status: "refused",
    targetId,
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  if (!own.canEdit) return refused("Dafür fehlt dir die Berechtigung.");
  const intent = text(form, "intent");
  if (intent === "cancel") return { status: "done" };
  const change = text(form, "change");
  const scope = text(form, "scope") || "subtree";
  if (
    !isTaskId(targetId) ||
    (change !== "add" && change !== "remove") ||
    (scope !== "subtree" && scope !== "task") ||
    (intent !== "preview" && intent !== "confirm")
  ) {
    return refused("Die Anfrage ist unvollständig. Wähle ein Projekt.");
  }
  const name = await targetName(who, own, change, targetId);
  if (name === undefined) {
    refresh();
    return refused(NOT_OFFERED[change]);
  }

  const look = (of: SubtreeScope) =>
    previewSharing(who, own.taskId, targetId, { change, scope: of });
  const whole = await look("subtree");
  const chosen = scope === "subtree" ? whole : await look("task");
  const subtasks =
    whole.status === "add" || whole.status === "remove"
      ? whole.subtasks
      : whole.status === "too_many_subtasks"
        ? "many"
        : "tasks" in whole
          ? whole.tasks.length + ("hidden" in whole ? whole.hidden : 0)
          : 0;
  const preview: SharePreview = {
    status: "preview",
    change,
    targetId,
    targetName: name,
    scope,
    subtasks,
    version: own.task.version,
    seen: null,
    newReaders: [],
    releasesAssignee: false,
    personalAndTeam: false,
    message: null,
  };
  if (chosen.status !== "add" && chosen.status !== "remove") {
    const message = refusalText(chosen);
    return isSubtaskRefusal(chosen)
      ? { ...preview, message }
      : refused(message);
  }
  preview.newReaders = chosen.newReaders;
  preview.releasesAssignee = chosen.releasesAssignee;
  preview.personalAndTeam = chosen.personalAndTeam;
  preview.seen = JSON.stringify([
    preview.newReaders.map(({ id }) => id).sort(),
    chosen.subtasks,
    preview.releasesAssignee,
    preview.personalAndTeam,
  ]);
  if (intent === "preview") return preview;

  if (text(form, "seen") !== preview.seen) {
    return {
      ...preview,
      message:
        "Seit der Vorschau hat sich etwas geändert. Prüfe die neue Vorschau und bestätige erneut.",
    };
  }
  const version = Number(text(form, "version"));
  if (!Number.isInteger(version)) return preview;
  const apply = change === "add" ? addTaskToProject : removeTaskFromProject;
  const result = await apply(who, own.taskId, targetId, version, scope);
  if (result.status === "version_conflict") {
    refresh();
    return {
      ...preview,
      version: result.currentVersion,
      message:
        "Die Aufgabe wurde inzwischen geändert. Prüfe die Vorschau und bestätige erneut.",
    };
  }
  if (result.status !== "ok" && result.status !== "removed") {
    refresh();
    return refused(refusalText(result));
  }
  // The task has no page in a project it left.
  if (change === "remove" && targetId === own.projectId.toLowerCase()) {
    if (text(form, "scripted")) return { status: "left" };
    redirect(projectPath(own.workspaceId, own.projectId), RedirectType.replace);
  }
  refresh();
  return { status: "done" };
}
