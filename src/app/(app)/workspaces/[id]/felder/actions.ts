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
  message,
  textField,
} from "@/app/_ui/field-actions";
import type { FieldFormState } from "@/app/_ui/field-admin";
import type { ConversionState } from "@/app/_ui/field-conversion";
import { createField, FIELD_TYPES } from "@/lib/fields";

const FORBIDDEN =
  "Dafür fehlt dir die Berechtigung. Wende dich an einen Admin des Workspace.";

export async function createFieldAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  const entered = {
    name: field(form, "name"),
    description: textField(form, "description"),
    type: choice(form, "type", FIELD_TYPES),
  };
  const result = await createField(await actor(), field(form, "workspaceId"), {
    ...entered,
    projectId: null,
  });
  if (result.status !== "created") {
    return answer(
      previous,
      "error",
      message(result.status, FORBIDDEN),
      entered,
    );
  }
  refresh();
  return answer(previous, "info", `„${result.field.name}“ angelegt.`);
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

export async function convertFieldAction(
  previous: ConversionState,
  form: FormData,
): Promise<ConversionState> {
  return convertFieldFromForm(previous, form, FORBIDDEN);
}
