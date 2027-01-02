"use server";

import { refresh } from "next/cache";
import { MESSAGES } from "@/app/_ui/field-actions";
import { COLORS, type Color } from "@/lib/catalogs";
import {
  bindField,
  changeField,
  changeProjectField,
  createOption,
  detachField,
  previewPromotion,
  promoteField,
  removeProjectField,
  type RemoveProjectFieldResult,
} from "@/lib/fields";
import { sessionActor } from "../data";

/** What can be done with a field from a task. Every operation checks the rights itself. */

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const GONE = "Dieses Feld gibt es hier nicht mehr. Lade die Seite neu.";
const CONFLICT =
  "Das Feld wurde inzwischen geändert. Der aktuelle Stand ist geladen. Prüfe ihn und versuche es erneut.";
const ARCHIVED = "Dieses Feld ist inzwischen archiviert. Lade die Seite neu.";

const REFUSALS: Record<string, string> = {
  ...MESSAGES,
  not_found: GONE,
  forbidden: FORBIDDEN,
  version_conflict: CONFLICT,
  archived: ARCHIVED,
  field_archived: ARCHIVED,
  not_for_tasks: GONE,
  of_project: "Das Feld gehört schon zu einem Projekt. Lade die Seite neu.",
  of_workspace: "Das Feld gehört schon zum Workspace. Lade die Seite neu.",
  not_bound: "Das Projekt nutzt dieses Feld nicht mehr. Lade die Seite neu.",
  automations_forbidden:
    "Regeln oder Webhooks des Projekts nennen das Feld, und dein Token darf sie nicht ändern. Nichts wurde geändert.",
};

/** Reloads when the page shows something that is not so anymore. */
function refusal(status: string) {
  if (status === "version_conflict") refresh();
  return REFUSALS[status] ?? FORBIDDEN;
}

/** The message when it was refused. */
export async function showAlwaysAction(
  projectId: string,
  bindingId: string,
  version: number,
  alwaysShown: boolean,
): Promise<string | undefined> {
  const result = await changeProjectField(
    await sessionActor(),
    String(projectId),
    String(bindingId),
    { version: Number(version), alwaysShown: Boolean(alwaysShown) },
  );
  if (result.status !== "changed") return refusal(result.status);
  refresh();
}

/** What takes the removal back. */
export type Removed =
  | Extract<RemoveProjectFieldResult, { status: "removed" }>["restore"]
  | { archivedId: string; version: number };

export async function removeFieldAction(
  projectId: string,
  bindingId: string,
  version: number,
): Promise<{ removed: Removed } | { message: string }> {
  const result = await removeProjectField(
    await sessionActor(),
    String(projectId),
    String(bindingId),
    { version: Number(version) },
  );
  if (result.status !== "removed" && result.status !== "archived") {
    return { message: refusal(result.status) };
  }
  refresh();
  return {
    removed:
      result.status === "removed"
        ? result.restore
        : { archivedId: result.field.id, version: result.field.version },
  };
}

/** The message when it could not be put back. */
export async function restoreFieldAction(
  workspaceId: string,
  projectId: string,
  removed: Removed,
): Promise<string | undefined> {
  const actor = await sessionActor();
  if ("archivedId" in removed) {
    const result = await changeField(
      actor,
      String(workspaceId),
      String(removed.archivedId),
      { version: Number(removed.version), archived: false },
    );
    if (result.status !== "changed") return refusal(result.status);
    refresh();
    return;
  }
  const { after, ...input } = removed;
  const bind = (after: string | null | undefined) =>
    bindField(actor, String(projectId), { ...input, target: "task", after });
  let result = await bind(after);
  // What it stood behind is gone: then at the end.
  if (result.status === "invalid_after") result = await bind(undefined);
  if (result.status !== "created" && result.status !== "already_bound") {
    return result.status === "invalid_default"
      ? result.message
      : refusal(result.status);
  }
  refresh();
}

export async function addValueAction(
  workspaceId: string,
  fieldId: string,
  name: string,
  color: Color,
): Promise<{ id: string } | { message: string }> {
  const result = await createOption(
    await sessionActor(),
    String(workspaceId),
    String(fieldId),
    {
      name: String(name),
      color: COLORS.find((one) => one === color) ?? COLORS[0]!,
      icon: null,
    },
  );
  if (result.status !== "created") return { message: refusal(result.status) };
  refresh();
  return { id: result.option.id };
}

export async function renameFieldAction(
  workspaceId: string,
  fieldId: string,
  version: number,
  name: string,
): Promise<{ message: string; version?: number } | undefined> {
  const result = await changeField(
    await sessionActor(),
    String(workspaceId),
    String(fieldId),
    { version: Number(version), name: String(name) },
  );
  if (result.status === "changed") return void refresh();
  return {
    message: refusal(result.status),
    version:
      result.status === "version_conflict" ? result.currentVersion : undefined,
  };
}

const nameTaken = (name: string) =>
  `Der Workspace hat schon ein Feld „${name}“. Benenne eines der beiden um und versuche es erneut.`;

export async function previewPromotionAction(
  workspaceId: string,
  fieldId: string,
): Promise<string | undefined> {
  const result = await previewPromotion(
    await sessionActor(),
    String(workspaceId),
    String(fieldId),
  );
  if (result.status !== "ok") return refusal(result.status);
  if (result.existing) return nameTaken(result.existing.name);
}

export async function promoteFieldAction(
  workspaceId: string,
  fieldId: string,
  version: number,
): Promise<{ message: string; version?: number } | undefined> {
  const result = await promoteField(
    await sessionActor(),
    String(workspaceId),
    String(fieldId),
    { version: Number(version) },
  );
  if (result.status === "promoted") return void refresh();
  if (result.status === "exists") {
    return { message: nameTaken(result.field.name) };
  }
  return {
    message: refusal(result.status),
    version:
      result.status === "version_conflict" ? result.currentVersion : undefined,
  };
}

export async function detachFieldAction(
  workspaceId: string,
  projectId: string,
  fieldId: string,
  version: number,
): Promise<{ message: string; version?: number } | undefined> {
  const result = await detachField(
    await sessionActor(),
    String(workspaceId),
    String(fieldId),
    { projectId: String(projectId), version: Number(version) },
  );
  if (result.status === "detached") return void refresh();
  return {
    message:
      result.status === "invalid_project" ? GONE : refusal(result.status),
    version:
      result.status === "version_conflict" ? result.currentVersion : undefined,
  };
}
