"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { taskPath } from "@/lib/auth/routes";
import { changeTask, createTask, getPlacement, moveTask } from "@/lib/tasks";
import { loadTaskForm, sessionActor } from "./data";
import { incompleteMessage } from "./incomplete";
import { allSections } from "./list-data";
import { openPartsNote } from "./subtask-info";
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
const FILL_IN =
  "Fülle sie in der Aufgabe aus und setze den Status dann erneut.";
const FILL_IN_FIRST =
  "Fülle sie aus oder lege die Aufgabe mit einem offenen Status an.";
const ASK = "Wende dich an jemanden, der das Projekt verwaltet.";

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
  const who = await sessionActor();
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
    case "incomplete":
      return failure(incompleteMessage(result.missing, FILL_IN_FIRST), entered);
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
        const { statusCategory, openSubtasks } = result.task;
        return {
          status: "saved",
          value: now ? valuesOfControl(control, now.values) : entered,
          version: now?.task?.version ?? result.task.version,
          notice:
            name === "status" && statusCategory === "done" && openSubtasks > 0
              ? openPartsNote(openSubtasks)
              : undefined,
        };
      }
      case "version_conflict":
        continue;
      case "invalid":
        return correct(result.field);
      case "incomplete":
        return refused(incompleteMessage(result.missing, FILL_IN), entered);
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

export type StatusState = {
  ok: boolean;
  message: string;
  /** What was asked for. */
  taskId: string;
  status: string;
  /** The message has to be shown although all went well. */
  notice?: boolean;
} | null;

/** Sets the status of a task of the project. */
export async function setStatusAction(
  _previous: StatusState,
  form: FormData,
): Promise<StatusState> {
  const who = await sessionActor();
  const taskId = text(form, "taskId");
  const status = text(form, "status");
  const answer = (ok: boolean, message: string): StatusState => ({
    ok,
    message,
    taskId,
    status,
  });
  const here = await getPlacement(who, text(form, "projectId"), taskId);
  const result = here
    ? await changeTask(who, taskId, {
        version: Number(text(form, "version")),
        status,
      })
    : { status: "not_found" as const };
  if (result.status !== "forbidden") refresh();
  switch (result.status) {
    case "changed": {
      const { statusCategory, openSubtasks } = result.task;
      if (statusCategory !== "done" || openSubtasks === 0) {
        return answer(true, "Status geändert.");
      }
      return {
        ...answer(true, `Status geändert. ${openPartsNote(openSubtasks)}`)!,
        notice: true,
      };
    }
    case "version_conflict":
      return answer(
        false,
        "Die Aufgabe wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
      );
    case "invalid":
      return answer(
        false,
        "Dieser Status ist nicht mehr wählbar. Wähle einen anderen.",
      );
    case "incomplete":
      return answer(false, incompleteMessage(result.missing, FILL_IN));
    case "forbidden":
      return answer(false, `${FORBIDDEN} ${ASK}`);
    case "not_found":
      return answer(false, `${GONE} Du siehst den aktuellen Stand.`);
  }
}

export type QuickAddState = {
  /** Counts the answers, so that the form is filled anew with each of them. */
  attempt: number;
  tone: "info" | "error";
  message: string;
  /** What the form shows: empty once the task exists. */
  values: Values;
  /** The task that was created. */
  taskId?: string;
} | null;

/** Whether the new task now stands in the section. */
async function place(
  who: Actor,
  projectId: string,
  taskId: string,
  section: string,
): Promise<boolean> {
  try {
    const placement = await getPlacement(who, projectId, taskId);
    if (!placement) return false;
    const result = await moveTask(who, projectId, taskId, {
      version: placement.version,
      section,
    });
    return result.status === "moved";
  } catch (error) {
    // The task exists already: an error page would invite to create it twice.
    console.error(error);
    return false;
  }
}

/** Creates a task from its title and the few things the list asks for. */
export async function quickAddAction(
  previous: QuickAddState,
  form: FormData,
): Promise<QuickAddState> {
  const who = await sessionActor();
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const section = text(form, "section");
  // Only sent where the place of the form stands for a status.
  const status = text(form, "status");
  const attempt = (previous?.attempt ?? 0) + 1;

  const data = await loadTaskForm(who, workspaceId, projectId, null);
  // Without the project there are no controls to read by, but the title is still worth keeping.
  const entered: Values = data
    ? readValues(form, data.controls)
    : { title: [text(form, "title")] };
  const failure = (message: string): QuickAddState => ({
    attempt,
    tone: "error",
    message,
    values: { ...entered, section: [section] },
  });
  if (!data?.canEdit) return failure(`${FORBIDDEN} ${KEEP}. ${ASK}`);

  const correct = (field: string) =>
    `${invalidMessage(data.controls, field)} Korrigiere die Angabe und sende sie erneut.`;

  const missing = data.quickAdd.required.find(
    ({ name }) => (entered[name] ?? []).length === 0,
  );
  if (missing) {
    return failure(`„${missing.label}“ ist ein Pflichtfeld. Fülle es aus.`);
  }
  const statuses = data.controls.find(({ name }) => name === "status")?.choices;
  if (status !== "" && !statuses?.some(({ id }) => id === status)) {
    // No refresh: it could remove the form together with the input.
    return failure(
      "Dieser Status ist nicht mehr wählbar. Nichts wurde angelegt. Kopiere den Titel, lade die Seite neu und lege die Aufgabe mit einem anderen Status an.",
    );
  }
  // Checked before anything is created, so that no task lands outside the chosen section.
  if (section !== "") {
    const sections = await allSections(who, projectId);
    if (!sections?.some(({ id }) => id === section)) {
      // No refresh: it would remove this form together with the input.
      return failure(
        "Diesen Abschnitt gibt es nicht mehr. Nichts wurde angelegt. Kopiere den Titel, lade die Seite neu und lege die Aufgabe in einem anderen Abschnitt an.",
      );
    }
  }
  const read = toChange(changedControls(data.controls, entered, {}), entered);
  if (!read.ok) {
    return failure(correct(read.control.name));
  }
  const result = await createTask(who, projectId, {
    ...read.change,
    title: read.change.title ?? "",
  });
  if (result.status === "invalid") return failure(correct(result.field));
  if (result.status === "incomplete") {
    return failure(incompleteMessage(result.missing, FILL_IN_FIRST));
  }
  if (result.status !== "created") {
    return failure(`${FORBIDDEN} ${KEEP}. ${ASK}`);
  }

  const { id, title } = result.task;
  const placed = section === "" || (await place(who, projectId, id, section));
  refresh();
  return {
    attempt,
    tone: placed ? "info" : "error",
    message: placed
      ? `„${title}“ angelegt.`
      : `„${title}“ wurde angelegt, steht aber unter „Ohne Abschnitt“, weil die Zuordnung fehlschlug. Lege sie nicht erneut an.`,
    values: { section: [section] },
    taskId: id,
  };
}
