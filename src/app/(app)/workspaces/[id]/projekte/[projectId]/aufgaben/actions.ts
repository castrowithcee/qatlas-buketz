"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH, taskPath } from "@/lib/auth/routes";
import { changeTask, createTask, getPlacement, moveTask } from "@/lib/tasks";
import { loadTaskForm } from "./data";
import { allSections } from "./list-data";
import {
  changedControls,
  inputNames,
  readBase,
  readValues,
  toChange,
  type Control,
  type Values,
} from "./values";

export type TaskFormState = {
  /** Counts the answers, so that the form is filled anew with each of them. */
  attempt: number;
  tone: "info" | "error";
  message: string;
  /** Offers to load the task as it is now, dropping what was entered. */
  reload?: true;
  /** What the form shows, and what it was based on; null: nothing that could be shown. */
  form: { values: Values; base: Values; version: number } | null;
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

/** Creates or changes a task. Only what was actually entered is sent on. */
export async function saveTaskAction(
  previous: TaskFormState,
  form: FormData,
): Promise<TaskFormState> {
  const who = await actor();
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const taskId = text(form, "taskId") || null;
  const attempt = (previous?.attempt ?? 0) + 1;
  const failure = (
    message: string,
    shown: NonNullable<TaskFormState>["form"],
  ): TaskFormState => ({ attempt, tone: "error", message, form: shown });

  const data = await loadTaskForm(who, workspaceId, projectId, taskId);
  if (!data) return failure(taskId ? GONE : FORBIDDEN, null);
  const { controls } = data;
  const values = readValues(form, controls);
  const base = readBase(form);
  const version = Number(text(form, "version"));
  const entered = { values: { ...data.values, ...values }, base, version };
  const changed = changedControls(controls, values, base);
  const read = toChange(changed, values);
  if (!read.ok) {
    return failure(invalidMessage(controls, read.control.name), entered);
  }

  if (taskId === null) {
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

  const result = await changeTask(who, taskId, { ...read.change, version });
  switch (result.status) {
    case "changed": {
      refresh();
      const now = await loadTaskForm(who, workspaceId, projectId, taskId);
      return {
        attempt,
        tone: "info",
        message: "Gespeichert.",
        form: now && {
          values: now.values,
          base: now.values,
          version: result.task.version,
        },
      };
    }
    case "version_conflict": {
      refresh();
      const now = await loadTaskForm(who, workspaceId, projectId, taskId);
      if (!now?.task) return failure(GONE, entered);
      // What was entered stays, everything else shows the current state.
      const kept = Object.fromEntries(
        changed.flatMap(inputNames).map((name) => [name, values[name] ?? []]),
      );
      const both = changedControls(changed, now.values, base).map(
        ({ label }) => `„${label}“`,
      );
      return {
        ...failure(
          "Die Aufgabe wurde inzwischen geändert. Deine Eingaben sind noch da, aber nicht gespeichert. " +
            (both.length > 0
              ? `Auch dort geändert: ${both.join(", ")}. Beim erneuten Speichern gilt deine Eingabe.`
              : "Speichere erneut, um sie zu übernehmen."),
          {
            values: { ...now.values, ...kept },
            base: now.values,
            version: now.task.version,
          },
        )!,
        reload: true,
      };
    }
    case "invalid":
      return failure(invalidMessage(controls, result.field), entered);
    case "forbidden":
      return failure(FORBIDDEN, entered);
    case "not_found":
      return failure(GONE, entered);
  }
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
  who: Awaited<ReturnType<typeof actor>>,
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
  const who = await actor();
  const workspaceId = text(form, "workspaceId");
  const projectId = text(form, "projectId");
  const section = text(form, "section");
  const attempt = (previous?.attempt ?? 0) + 1;

  const data = await loadTaskForm(who, workspaceId, projectId, null);
  const entered = data ? readValues(form, data.controls) : {};
  const failure = (message: string): QuickAddState => ({
    attempt,
    tone: "error",
    message,
    values: { ...entered, section: [section] },
  });
  if (!data?.canEdit) return failure(FORBIDDEN);

  const missing = data.quickAdd.required.find(
    ({ name }) => (entered[name] ?? []).length === 0,
  );
  if (missing) {
    return failure(`„${missing.label}“ ist ein Pflichtfeld. Fülle es aus.`);
  }
  // Checked before anything is created, so that no task lands outside the chosen section.
  if (section !== "") {
    const sections = await allSections(who, projectId);
    if (!sections?.some(({ id }) => id === section)) {
      refresh();
      return failure(
        "Diesen Abschnitt gibt es nicht mehr. Nichts wurde angelegt. Wähle einen anderen oder lade die Seite neu.",
      );
    }
  }
  const read = toChange(changedControls(data.controls, entered, {}), entered);
  if (!read.ok) {
    return failure(invalidMessage(data.controls, read.control.name));
  }
  const result = await createTask(who, projectId, {
    ...read.change,
    title: read.change.title ?? "",
  });
  if (result.status === "invalid") {
    return failure(invalidMessage(data.controls, result.field));
  }
  if (result.status !== "created") return failure(FORBIDDEN);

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
