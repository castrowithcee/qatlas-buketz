import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { loadTaskForm } from "./data";
import { isTaskId } from "./detail/task-id";

// What the actions on a task share. Not a "use server" file: nothing here may be called from
// the client.

export const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und versuche es dann erneut.";
export const GONE = "Die Aufgabe gibt es hier nicht mehr. Lade die Seite neu.";

export const text = (form: FormData, name: string) =>
  String(form.get(name) ?? "");
export const sessionActor = async () => getSessionActor(await headers());

/** The task of the address, only if it is part of the project and the actor sees it. */
export async function taskOf(who: Actor, form: FormData) {
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const taskId = text(form, "taskId");
  if (![workspaceId, projectId, taskId].every(isTaskId)) return null;
  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  return data?.task
    ? {
        workspaceId,
        projectId,
        taskId: data.task.id,
        task: data.task,
        canEdit: data.canEdit,
      }
    : null;
}
