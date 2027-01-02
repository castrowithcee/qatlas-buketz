"use server";

import { refresh } from "next/cache";
import type { TrashAnswer } from "../projekte/[projectId]/einstellungen/papierkorb/trash-list";
import { actor, field as entry, MESSAGES } from "@/app/_ui/field-actions";
import {
  deleteField,
  deleteOption,
  previewFieldDeletion,
  previewOptionDeletion,
  restoreField,
  restoreOption,
  type FieldDeletionPreview,
  type OptionDeletionPreview,
} from "@/lib/fields";
import { fieldTrashPage } from "./field-trash-data";

const CONFLICT =
  "Inzwischen wurde etwas geändert. Der aktuelle Stand ist geladen, versuche es erneut.";
const GONE =
  "Das lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, oder es wurde bereits wiederhergestellt.";

const REFUSED = {
  not_found: MESSAGES.not_found,
  forbidden: MESSAGES.forbidden,
  totp_required: MESSAGES.totp_required,
  no_options: MESSAGES.no_options,
  invalid_replacement:
    "Durch diesen Wert lässt sich nicht ersetzen. Wähle einen anderen.",
  version_conflict: CONFLICT,
} as const;

export type Refused = {
  status: "refused";
  message: string;
  /** The current one after a conflict. */
  version?: number;
};

function refused(result: {
  status: keyof typeof REFUSED;
  currentVersion?: number;
}): Refused {
  if (result.status === "version_conflict") refresh();
  return {
    status: "refused",
    message: REFUSED[result.status],
    version: result.currentVersion,
  };
}

/** Deletes an unused field at once. A used one only once `confirmed`, else says what uses it. */
export async function deleteFieldAction(
  workspaceId: string,
  fieldId: string,
  version: number,
  confirmed: boolean,
): Promise<
  | { status: "deleted"; version: number }
  | { status: "used"; preview: FieldDeletionPreview }
  | Refused
> {
  const who = await actor();
  if (!confirmed) {
    const preview = await previewFieldDeletion(
      who,
      String(workspaceId),
      String(fieldId),
    );
    if (preview.status !== "ok") return refused(preview);
    if (preview.inUse) return { status: "used", preview };
  }
  const result = await deleteField(who, String(workspaceId), String(fieldId), {
    version: Number(version),
  });
  if (result.status !== "deleted") return refused(result);
  refresh();
  return { status: "deleted", version: result.field.version };
}

/** Takes an unused option away at once, a used one only once `confirmed`. */
export async function deleteOptionAction(
  workspaceId: string,
  fieldId: string,
  optionId: string,
  version: number,
  replaceWith: string | null,
  confirmed: boolean,
): Promise<
  | { status: "deleted"; version: number }
  | { status: "deactivated" }
  | { status: "used"; preview: OptionDeletionPreview }
  | Refused
> {
  const who = await actor();
  const at = [String(workspaceId), String(fieldId), String(optionId)] as const;
  if (!confirmed) {
    const preview = await previewOptionDeletion(who, ...at);
    if (preview.status !== "ok") return refused(preview);
    if (preview.inUse) return { status: "used", preview };
  }
  const result = await deleteOption(who, ...at, {
    version: Number(version),
    replaceWith: replaceWith ? String(replaceWith) : undefined,
  });
  if (result.status === "deleted") {
    refresh();
    return { status: "deleted", version: result.option.version };
  }
  if (result.status !== "deactivated") return refused(result);
  refresh();
  return { status: "deactivated" };
}

/** What was refused, or nothing when the field is back. */
export async function restoreDeletedFieldAction(
  workspaceId: string,
  fieldId: string,
  version: number,
): Promise<string | undefined> {
  const result = await restoreField(
    await actor(),
    String(workspaceId),
    String(fieldId),
    { version: Number(version) },
  );
  if (result.status === "not_found") return GONE;
  if (result.status !== "restored") return refused(result).message;
  refresh();
}

export async function restoreDeletedOptionAction(
  workspaceId: string,
  fieldId: string,
  optionId: string,
  version: number,
): Promise<string | undefined> {
  const result = await restoreOption(
    await actor(),
    String(workspaceId),
    String(fieldId),
    String(optionId),
    { version: Number(version) },
  );
  if (result.status === "not_found") return GONE;
  if (result.status !== "restored") return refused(result).message;
  refresh();
}

/** Restores from a list of the trash. `key` is `field:<field>` or `option:<field>:<option>`. */
export async function restoreFieldTrashAction(
  previous: TrashAnswer | null,
  form: FormData,
): Promise<TrashAnswer> {
  const id = entry(form, "key");
  const [kind, fieldId = "", optionId = ""] = id.split(":");
  const workspaceId = entry(form, "workspaceId");
  const input = { version: Number(entry(form, "version")) };
  const who = await actor();
  const before = previous?.gone ?? [];
  const result =
    kind === "option"
      ? await restoreOption(who, workspaceId, fieldId, optionId, input)
      : await restoreField(who, workspaceId, fieldId, input);
  if (result.status === "restored") {
    refresh();
    const { name } = "option" in result ? result.option : result.field;
    return { status: "restored", title: name, id, gone: [...before, id] };
  }
  if (result.status === "not_found") {
    refresh();
    return { status: "refused", message: GONE, id, gone: [...before, id] };
  }
  const { message } = refused(result);
  return { status: "refused", message, id, gone: before };
}

/** What was deleted before what is shown; null when it cannot be read. */
export async function olderFieldTrashAction(
  workspaceId: string,
  projectId: string | null,
  after: string,
) {
  return fieldTrashPage(
    await actor(),
    String(workspaceId),
    projectId === null ? null : String(projectId),
    String(after),
  );
}
