"use server";

import { refresh } from "next/cache";
import {
  actor,
  answer,
  changeFieldFromForm,
  changeOptionFromForm,
  choice,
  convertFieldFromForm,
  createOptionFromForm,
  field,
  MESSAGES,
  textField,
} from "@/app/_ui/field-actions";
import type { FieldFormState } from "@/app/_ui/field-admin";
import type { ConversionState } from "@/app/_ui/field-conversion";
import { readFieldValue } from "@/app/_ui/field-value";
import {
  bindField,
  changeProjectField,
  createField,
  FIELD_TARGETS,
  FIELD_TYPES,
  TEXT_VALUE_MAX_LENGTH,
  type BindFieldResult,
  type ChangeProjectFieldResult,
  type FieldType,
  type FieldValue,
} from "@/lib/fields";
import { changeProject } from "@/lib/projects";

const FORBIDDEN =
  "Dafür fehlt dir die Berechtigung. Wende dich an einen Verwalter des Projekts.";

type Refusal = Exclude<
  (BindFieldResult | ChangeProjectFieldResult)["status"],
  "created" | "changed" | "invalid_default"
>;
const BINDING_MESSAGES: Record<Refusal, string> = {
  not_found: MESSAGES.not_found,
  forbidden: FORBIDDEN,
  invalid_field: "Dieses Feld steht hier nicht zur Wahl. Lade die Seite neu.",
  archived: "Dieses Feld ist inzwischen archiviert. Lade die Seite neu.",
  already_bound: "Dieses Feld ist schon hinzugefügt. Lade die Seite neu.",
  invalid_after: MESSAGES.invalid_after,
  version_conflict: MESSAGES.version_conflict,
};

const INVALID: Record<FieldType, string> = {
  text: `Der Text ist länger als ${TEXT_VALUE_MAX_LENGTH} Zeichen oder enthält Zeichen, die sich nicht speichern lassen.`,
  number: "Das ist keine Zahl.",
  date: "Das ist kein gültiges Datum.",
  checkbox: "Wähle Ja oder Nein.",
  single_select: "Diese Option ist nicht mehr wählbar. Wähle eine andere.",
  multi_select:
    "Eine der Optionen ist nicht mehr wählbar. Ändere deine Auswahl.",
  person: "Diese Person ist nicht mehr wählbar. Wähle eine andere.",
};

const texts = (form: FormData, name: string) =>
  form.getAll(name).map((entry) => String(entry));

/** Adds a field of the catalog to the tasks or to the project itself, as the last one. */
export async function addFieldAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  const result = await bindField(await actor(), field(form, "projectId"), {
    fieldId: field(form, "fieldId"),
    target: choice(form, "target", FIELD_TARGETS),
    required: false,
    defaultValue: null,
  });
  if (result.status !== "created") {
    return answer(
      previous,
      "error",
      result.status === "invalid_default"
        ? result.message
        : BINDING_MESSAGES[result.status],
    );
  }
  refresh();
  return answer(previous, "info", `„${result.projectField.name}“ hinzugefügt.`);
}

/** Creates a field for this project alone and adds it right away. */
export async function createFieldAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  const who = await actor();
  const projectId = field(form, "projectId");
  const target = choice(form, "target", FIELD_TARGETS);
  const entered = {
    name: field(form, "name"),
    description: textField(form, "description"),
    type: choice(form, "type", FIELD_TYPES),
  };
  const created = await createField(who, field(form, "workspaceId"), {
    ...entered,
    projectId,
  });
  if (created.status !== "created") {
    return answer(
      previous,
      "error",
      created.status === "forbidden" ? FORBIDDEN : MESSAGES[created.status],
      entered,
    );
  }
  const bound = await bindField(who, projectId, {
    fieldId: created.field.id,
    target,
    required: false,
    defaultValue: null,
  });
  refresh();
  // The definition exists by now and stays in the list of fields to add.
  return bound.status === "created"
    ? answer(previous, "info", `„${created.field.name}“ angelegt.`)
    : answer(
        previous,
        "error",
        `„${created.field.name}“ ist angelegt, aber nicht hinzugefügt. Füge es aus der Liste hinzu.`,
      );
}

export async function changeFieldAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  return changeFieldFromForm(previous, form, FORBIDDEN);
}

export async function createOptionAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  return createOptionFromForm(previous, form, FORBIDDEN);
}

export async function changeOptionAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  return changeOptionFromForm(previous, form, FORBIDDEN);
}

/** Moves a field one place up or down within its list. */
export async function orderFieldAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  const after =
    form.get("intent") === "up"
      ? field(form, "upAfter") || null
      : field(form, "downAfter");
  const result = await changeProjectField(
    await actor(),
    field(form, "projectId"),
    field(form, "bindingId"),
    { version: Number(field(form, "version")), after },
  );
  if (result.status === "changed") {
    refresh();
    return answer(previous, "info", "Verschoben.");
  }
  if (result.status === "version_conflict") refresh();
  return answer(
    previous,
    "error",
    result.status === "invalid_default"
      ? result.message
      : BINDING_MESSAGES[result.status],
  );
}

export type ValueFormState = {
  tone: "info" | "error";
  message: string;
  /** Counts the answers, so that the inputs are filled anew after each. */
  attempt: number;
  /** What was changed and not accepted. */
  entered?: { value?: string[]; required?: boolean };
} | null;

const valueAnswer = (
  previous: ValueFormState,
  tone: "info" | "error",
  message: string,
  entered?: NonNullable<ValueFormState>["entered"],
): ValueFormState => ({
  tone,
  message,
  entered,
  attempt: (previous?.attempt ?? 0) + 1,
});

/** The same value whatever the order of several options is. */
const comparable = (value: unknown) =>
  JSON.stringify(Array.isArray(value) ? [...value].sort() : value);

/** Saves required and default value of a field. */
export async function changeBindingAction(
  previous: ValueFormState,
  form: FormData,
): Promise<ValueFormState> {
  const type = choice(form, "type", FIELD_TYPES);
  const sent = texts(form, "value");
  const required = form.has("required");
  const value = readFieldValue(type, sent);
  // An untouched default is not sent: its option may be inactive by now, and it may stay.
  const untouched =
    comparable(value) ===
    comparable(JSON.parse(field(form, "base")) as FieldValue);
  const result = await changeProjectField(
    await actor(),
    field(form, "projectId"),
    field(form, "bindingId"),
    {
      version: Number(field(form, "version")),
      required,
      defaultValue: untouched ? undefined : value,
    },
  );
  if (result.status === "changed") {
    refresh();
    return valueAnswer(previous, "info", "Gespeichert.");
  }
  if (result.status === "version_conflict") refresh();
  return valueAnswer(
    previous,
    "error",
    result.status === "invalid_default"
      ? INVALID[type]
      : BINDING_MESSAGES[result.status],
    {
      value: untouched ? undefined : sent,
      required:
        String(required) === field(form, "baseRequired") ? undefined : required,
    },
  );
}

/** Saves the value of one field of the project itself. */
export async function saveValueAction(
  previous: ValueFormState,
  form: FormData,
): Promise<ValueFormState> {
  const type = choice(form, "type", FIELD_TYPES);
  const entered = { value: texts(form, "value") };
  const result = await changeProject(await actor(), field(form, "projectId"), {
    version: Number(field(form, "version")),
    customFields: {
      [field(form, "fieldId")]: readFieldValue(type, entered.value),
    },
  });
  if (result.status === "changed") {
    refresh();
    return valueAnswer(previous, "info", "Gespeichert.");
  }
  if (result.status === "version_conflict") refresh();
  // Everything else concerns changes that this form does not make.
  const messages: Partial<Record<typeof result.status, string>> = {
    invalid: INVALID[type],
    version_conflict:
      "Das Projekt wurde inzwischen geändert. Der aktuelle Stand ist geladen, deine Eingabe bleibt im Formular. Prüfe beides und versuche es erneut.",
    not_found: "Dieses Projekt gibt es nicht. Lade die Seite neu.",
  };
  return valueAnswer(
    previous,
    "error",
    messages[result.status] ?? FORBIDDEN,
    entered,
  );
}

export async function convertFieldAction(
  previous: ConversionState,
  form: FormData,
): Promise<ConversionState> {
  return convertFieldFromForm(previous, form, FORBIDDEN);
}
