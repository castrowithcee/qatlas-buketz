"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  addDependency,
  getTaskLinks,
  getTaskView,
  removeDependency,
  searchTasks,
  type DependentTask,
} from "@/lib/tasks";
import { loadTaskForm } from "./data";
import { isTaskId } from "./detail/task-id";

export type Direction = "blockedBy" | "blocks";
export type SearchHit = DependentTask & { editable: boolean };
export type SearchAnswer =
  | { status: "found"; query: string; hits: SearchHit[]; more: boolean }
  | { status: "refused"; query: string; message: string };
export type ChangeAnswer =
  { status: "done" } | { status: "refused"; query: string; message: string };

const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und versuche es dann erneut.";
const GONE = "Die Aufgabe gibt es hier nicht mehr. Lade die Seite neu.";
const OTHER_GONE =
  "Die gewählte Aufgabe gibt es nicht mehr oder du siehst sie nicht. Suche erneut.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const FORBIDDEN_OTHER =
  "Dafür musst du auch die andere Aufgabe bearbeiten dürfen. Bitte jemanden mit diesem Recht.";
const CYCLE =
  "Das ergäbe einen Kreis, in dem Aufgaben aufeinander warten. Entferne zuerst eine Abhängigkeit dieser Kette oder wähle eine andere Aufgabe.";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const sessionActor = async () => getSessionActor(await headers());

/** The task of the address, only if it is part of the project and the actor sees it. */
async function taskOf(who: Actor, form: FormData) {
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const taskId = text(form, "taskId");
  if (![workspaceId, projectId, taskId].every(isTaskId)) return null;
  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  return data?.task
    ? { projectId, taskId: data.task.id, canEdit: data.canEdit }
    : null;
}

export async function searchTasksAction(
  _previous: SearchAnswer | null,
  form: FormData,
): Promise<SearchAnswer> {
  const query = text(form, "query");
  const refused = (message: string): SearchAnswer => ({
    status: "refused",
    query,
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  if (!own.canEdit) return refused(FORBIDDEN);
  const found = await searchTasks(who, own.projectId, query, own.taskId);
  if (!found) return refused(GONE);
  const links = await getTaskLinks(
    who,
    own.projectId,
    found.items.map(({ id }) => id),
  );
  return {
    status: "found",
    query,
    more: found.more,
    hits: found.items.map((hit) => ({
      ...hit,
      editable: links.some(({ id, editable }) => id === hit.id && editable),
    })),
  };
}

/** Adds (intent add) or ends a dependency between the task of the address and another one. */
export async function changeDependencyAction(
  _previous: ChangeAnswer | null,
  form: FormData,
): Promise<ChangeAnswer> {
  const refused = (message: string): ChangeAnswer => ({
    status: "refused",
    query: text(form, "query"),
    message,
  });
  const who = await sessionActor();
  if (!who) return refused(SIGNED_OUT);
  const own = await taskOf(who, form);
  if (!own) return refused(GONE);
  if (!own.canEdit) return refused(FORBIDDEN);
  const other = text(form, "otherId");
  const direction = text(form, "direction");
  const intent = text(form, "intent");
  if (
    !isTaskId(other) ||
    (direction !== "blockedBy" && direction !== "blocks") ||
    (intent !== "add" && intent !== "remove")
  ) {
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  const add = intent === "add";
  // Only tasks of this project are added; an existing dependency may lead elsewhere.
  if (add && !(await getTaskView(who, own.projectId, other))) {
    return refused(OTHER_GONE);
  }
  const change = add ? addDependency : removeDependency;
  const result =
    direction === "blockedBy"
      ? await change(who, own.taskId, other)
      : await change(who, other, own.taskId);
  switch (result.status) {
    case "ok":
      refresh();
      return { status: "done" };
    case "cycle":
      return refused(CYCLE);
    case "forbidden":
      return refused(direction === "blocks" ? FORBIDDEN_OTHER : FORBIDDEN);
    case "other_workspace":
      return refused(
        "Die Aufgaben gehören zu verschiedenen Workspaces. Wähle eine andere Aufgabe.",
      );
    case "not_found":
    case "blocker_not_found":
      // Somebody else was faster: show what holds now.
      refresh();
      return refused(
        add
          ? OTHER_GONE
          : "Diese Abhängigkeit gibt es nicht mehr oder du siehst die andere Aufgabe nicht.",
      );
  }
}
