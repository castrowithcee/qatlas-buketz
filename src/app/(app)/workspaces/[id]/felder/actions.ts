"use server";

import { refresh } from "next/cache";
import type { Outcome } from "@/app/_ui/entry-table";
import {
  actor,
  changeFieldEntry,
  changeFieldFromForm,
  changeOptionEntry,
  choice,
  convertFieldFromForm,
  createOptionEntry,
  field,
  message,
} from "@/app/_ui/field-actions";
import type { FieldFormState } from "@/app/_ui/field-admin";
import type { ConversionState } from "@/app/_ui/field-conversion";
import { createField, FIELD_TYPES } from "@/lib/fields";
import { formOptions } from "@/app/_ui/new-options-schema";

const FORBIDDEN =
  "Dafür fehlt dir die Berechtigung. Wende dich an einen Admin des Workspace.";

export async function createFieldAction(form: FormData): Outcome {
  const result = await createField(await actor(), field(form, "workspaceId"), {
    name: field(form, "name"),
    type: choice(form, "type", FIELD_TYPES),
    options: formOptions(form),
    projectId: null,
  });
  if (result.status !== "created") {
    return { message: message(result.status, FORBIDDEN) };
  }
  refresh();
}

/** Renames, archives or brings back from the row. */
export async function changeEntryAction(form: FormData): Outcome {
  return changeFieldEntry(form, FORBIDDEN);
}

export async function changeFieldAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  return changeFieldFromForm(previous, form, FORBIDDEN);
}

export async function createOptionAction(form: FormData): Outcome {
  return createOptionEntry(form, FORBIDDEN);
}

export async function changeOptionAction(form: FormData): Outcome {
  return changeOptionEntry(form, FORBIDDEN);
}

export async function convertFieldAction(
  previous: ConversionState,
  form: FormData,
): Promise<ConversionState> {
  return convertFieldFromForm(previous, form, FORBIDDEN);
}
