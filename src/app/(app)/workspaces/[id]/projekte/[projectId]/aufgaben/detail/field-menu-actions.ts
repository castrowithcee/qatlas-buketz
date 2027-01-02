"use server";

import { refresh } from "next/cache";
import { addTaskField, FIELD_TYPES, type FieldType } from "@/lib/fields";
import { sessionActor } from "../data";

export type NewTaskField =
  { fieldId: string } | { name: string; type: FieldType; options?: string[] };

const MESSAGES = {
  not_found: "Die Aufgabe oder das Projekt gibt es nicht. Lade die Seite neu.",
  forbidden:
    "Dafür fehlt dir die Berechtigung. Wende dich an einen Verwalter des Projekts.",
  invalid_field: "Dieses Feld gibt es nicht. Lade die Seite neu.",
  archived: "Dieses Feld wurde archiviert. Lade die Seite neu.",
  already_bound: "Das Projekt nutzt dieses Feld schon. Lade die Seite neu.",
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen. Kürze ihn.",
  invalid_options:
    "Nenne mindestens eine Option mit höchstens 100 Zeichen, eine je Zeile.",
  invalid_icon: "Dieses Symbol gibt es nicht. Wähle ein anderes.",
};

/** Adds a field to the tasks of a project of this task. The name is that of its control. */
export async function addTaskFieldAction(
  projectId: string,
  taskId: string,
  input: NewTaskField,
): Promise<
  { status: "added"; name: string } | { status: "refused"; message: string }
> {
  const result = await addTaskField(
    await sessionActor(),
    projectId,
    taskId,
    "fieldId" in input
      ? { fieldId: String(input.fieldId) }
      : {
          name: String(input.name),
          type: FIELD_TYPES.find((type) => type === input.type) ?? "text",
          options: input.options?.map(String),
        },
  );
  if (result.status !== "added") {
    if (result.status === "already_bound") refresh();
    return { status: "refused", message: MESSAGES[result.status] };
  }
  refresh();
  return { status: "added", name: `field.${result.fieldId}` };
}
