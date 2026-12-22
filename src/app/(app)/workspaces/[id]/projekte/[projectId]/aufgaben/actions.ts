"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH, taskPath } from "@/lib/auth/routes";
import { changeTask, createTask } from "@/lib/tasks";
import { loadTaskForm } from "./data";
import {
  changedControls,
  readBase,
  readValues,
  toChange,
  valuesOfControl,
  type Control,
  type Values,
} from "./values";

export type TaskFormState = {
  /** Counts the answers, so that the form is filled anew with each of them. */
  attempt: number;
  message: string;
  /** What the form shows, and what it was based on; null: nothing that could be shown. */
  form: { values: Values; base: Values } | null;
} | null;

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const GONE = "Die Aufgabe gibt es hier nicht mehr.";

async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

/** The domain operations name the field in the words of the API. */
function invalidMessage(controls: Control[], field: string): string {
  const name = field.replace(/^customFields\./, "field.");
  const control = controls.find((entry) => entry.name === name);
  if (name === "title") return "Der Titel fehlt oder ist zu lang.";
  if (control?.kind === "moment") {
    return `„${control.label}“ ist kein gültiger Termin. Eine Uhrzeit braucht ein Datum und eine Zeitzone.`;
  }
  return `„${control?.label ?? "Eine Angabe"}“ ist nicht gültig oder nicht mehr wählbar.`;
}

/** Creates a task. Only what was actually entered is sent on. */
export async function createTaskAction(
  previous: TaskFormState,
  form: FormData,
): Promise<TaskFormState> {
  const who = await actor();
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const failure = (
    message: string,
    shown: NonNullable<TaskFormState>["form"],
  ): TaskFormState => ({
    attempt: (previous?.attempt ?? 0) + 1,
    message,
    form: shown,
  });

  const data = await loadTaskForm(who, workspaceId, projectId, null);
  if (!data) return failure(FORBIDDEN, null);
  const { controls } = data;
  const values = readValues(form, controls);
  const base = readBase(form);
  const entered = { values: { ...data.values, ...values }, base };
  const read = toChange(changedControls(controls, values, base), values);
  if (!read.ok) {
    return failure(invalidMessage(controls, read.control.name), entered);
  }
  const result = await createTask(who, projectId, {
    ...read.change,
    title: read.change.title ?? "",
  });
  switch (result.status) {
    case "created":
      redirect(taskPath(workspaceId, projectId, result.task.id));
    case "invalid":
      return failure(invalidMessage(controls, result.field), entered);
    default:
      return failure(FORBIDDEN, entered);
  }
}

/** The values are those of the one control that was sent. */
export type ValueAnswer =
  | Extract<SaveAnswer<Values>, { status: "saved" }>
  | (Extract<SaveAnswer<Values>, { status: "refused" }> & { entered: Values });

const KEEP = "Kopiere deine Eingabe, wenn du sie noch brauchst";
const ATTEMPTS = 5;

/**
 * Changes one value of a task, named by `control`. The basis is the value the person saw: while the
 * task still holds it, changes of other values are no conflict. The version of that check goes along
 * with the change, so nothing can come in between.
 */
export async function saveValueAction(
  _previous: ValueAnswer | null,
  form: FormData,
): Promise<ValueAnswer> {
  const refused = (
    message: string,
    entered: Values,
    current?: Values,
  ): ValueAnswer => ({ status: "refused", message, entered, current });
  const name = text(form, "control");
  const raw: Values = {};
  for (const key of new Set(form.keys())) {
    if (key === name || key.startsWith(`${name}.`)) {
      raw[key] = form.getAll(key).map(String).filter(Boolean);
    }
  }

  const who = await getSessionActor(await headers());
  if (!who) {
    return refused(
      "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und sende deine Eingabe dann erneut.",
      raw,
    );
  }
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const taskId = text(form, "taskId");
  const base = readBase(form);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const data = await loadTaskForm(who, workspaceId, projectId, taskId);
    if (!data?.task) return refused(`${GONE} ${KEEP}.`, raw);
    const control = data.controls.find((entry) => entry.name === name);
    if (!control || control.archived) {
      return refused(
        `Diese Angabe lässt sich nicht mehr ändern. ${KEEP}, und lade die Seite neu.`,
        raw,
      );
    }
    const entered = readValues(form, [control]);
    if (!data.canEdit) {
      return refused(
        `${FORBIDDEN} ${KEEP}, und wende dich an jemanden, der das Projekt verwaltet.`,
        entered,
      );
    }
    const current = valuesOfControl(control, data.values);
    const differs = (a: Values, b: Values) =>
      changedControls([control], a, b).length > 0;
    if (!differs(entered, current) || !differs(entered, base)) {
      if (differs(entered, base)) refresh();
      return { status: "saved", value: current, version: data.task.version };
    }
    if (differs(current, base)) {
      refresh();
      return refused(
        `„${control.label}“ wurde inzwischen geändert. Deine Eingabe ist noch da, aber nicht gespeichert. Wähle, was gelten soll.`,
        entered,
        current,
      );
    }
    const correct = (field: string) =>
      refused(
        `${invalidMessage(data.controls, field)} Korrigiere die Angabe und sende sie erneut.`,
        entered,
      );
    const read = toChange([control], entered);
    if (!read.ok) return correct(name);
    const result = await changeTask(who, taskId, {
      ...read.change,
      version: data.task.version,
    });
    switch (result.status) {
      case "changed": {
        refresh();
        const now = await loadTaskForm(who, workspaceId, projectId, taskId);
        return {
          status: "saved",
          value: now ? valuesOfControl(control, now.values) : entered,
          version: now?.task?.version ?? result.task.version,
        };
      }
      case "version_conflict":
        continue;
      case "invalid":
        return correct(result.field);
      case "forbidden":
        return refused(`${FORBIDDEN} ${KEEP}.`, entered);
      case "not_found":
        return refused(`${GONE} ${KEEP}.`, entered);
    }
  }
  return refused(
    "Die Aufgabe wird gerade mehrfach geändert. Deine Eingabe ist noch da, sende sie erneut.",
    raw,
  );
}

export type ToggleState = { message: string } | null;

/** Sets the status that the checkbox stands for. */
export async function setStatusAction(
  _previous: ToggleState,
  form: FormData,
): Promise<ToggleState> {
  const result = await changeTask(await actor(), text(form, "taskId"), {
    version: Number(text(form, "version")),
    status: text(form, "status"),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return null;
    case "version_conflict":
      refresh();
      return {
        message:
          "Die Aufgabe wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
      };
    case "invalid":
      return { message: "Dieser Status ist nicht mehr wählbar." };
    case "forbidden":
      return { message: FORBIDDEN };
    case "not_found":
      return { message: GONE };
  }
}
