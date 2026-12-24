"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import {
  SIGN_IN_PATH,
  workspaceRolePath,
  workspaceRolesPath,
} from "@/lib/auth/routes";
import type { Permission } from "@/lib/permissions/catalog";
import {
  changeRole,
  copyRole,
  createRole,
  deleteRole,
  getRole,
  type RoleLevel,
} from "@/lib/roles";
import { MESSAGES } from "./messages";
import { permissionLabels } from "./text";

export type RoleState = {
  tone: "info" | "error";
  message: string;
  /** Kept in the form after a refusal. */
  entered?: { name: string; level: RoleLevel };
  /** After a conflict: the version the message describes. */
  version?: number;
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export async function createRoleAction(
  _previous: RoleState,
  form: FormData,
): Promise<RoleState> {
  const who = await actor();
  const workspaceId = field(form, "workspaceId");
  const sourceId = field(form, "sourceId");
  const name = field(form, "name");
  const level: RoleLevel =
    field(form, "level") === "place" ? "place" : "workspace";
  const result = sourceId
    ? await copyRole(who, workspaceId, sourceId, name)
    : await createRole(who, workspaceId, {
        level,
        name,
        permissions: level === "place" ? ["project.view"] : [],
      });
  if (result.status === "created") {
    refresh();
    redirect(workspaceRolePath(workspaceId, result.role.id));
  }
  return {
    tone: "error",
    message: MESSAGES[result.status],
    entered: { name, level },
  };
}

export async function changeRoleAction(
  _previous: RoleState,
  form: FormData,
): Promise<RoleState> {
  const who = await actor();
  const workspaceId = field(form, "workspaceId");
  const roleId = field(form, "roleId");
  const result = await changeRole(who, workspaceId, roleId, {
    version: Number(field(form, "version")),
    name: field(form, "name"),
    // The operation refuses what is no permission.
    permissions: form.getAll("permission") as Permission[],
  });
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Gespeichert." };
  }
  if (result.status === "version_conflict") {
    refresh();
    const now = await getRole(who, workspaceId, roleId);
    const rights = now && permissionLabels(now.level, now.permissions);
    return {
      tone: "error",
      message:
        "Die Rolle wurde inzwischen geändert. " +
        (now
          ? `Gespeichert ist jetzt der Name „${now.name}“ mit ${rights!.length === 0 ? "keinem Recht" : `diesen Rechten: ${rights!.join(", ")}`}. `
          : "") +
        "Prüfe den Stand und speichere erneut.",
      version: now?.version ?? result.currentVersion,
    };
  }
  return { tone: "error", message: MESSAGES[result.status] };
}

export async function deleteRoleAction(
  _previous: RoleState,
  form: FormData,
): Promise<RoleState> {
  const workspaceId = field(form, "workspaceId");
  const result = await deleteRole(
    await actor(),
    workspaceId,
    field(form, "roleId"),
    {
      version: Number(field(form, "version")),
      replacementId: field(form, "replacementId") || null,
    },
  );
  if (result.status === "deleted") {
    refresh();
    redirect(workspaceRolesPath(workspaceId));
  }
  // The page then shows the role, its users and the replacements as they are now.
  refresh();
  return {
    tone: "error",
    message:
      result.status === "version_conflict"
        ? "Die Rolle wurde inzwischen geändert. Prüfe den aktuellen Stand und bestätige das Löschen erneut."
        : MESSAGES[result.status],
  };
}
