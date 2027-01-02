"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { personalPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import { createOwnBase } from "@/lib/bases";
import { openPersonal } from "@/lib/personal";
import { createOwnProject } from "@/lib/projects";

/** Opens the own area of the workspace, which arises with the first call. */
export async function openPersonalAction(form: FormData): Promise<void> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const workspaceId = String(form.get("workspaceId") ?? "");
  const result = await openPersonal(actor, workspaceId);
  if (result.status !== "open") notFound();
  redirect(personalPath(workspaceId, result.personal.id));
}

const CREATE_REFUSALS = {
  not_found: "Du gehörst nicht mehr zu diesem Workspace.",
  forbidden: "Du darfst hier kein eigenes Projekt anlegen.",
  invalid_name: "Gib einen Namen mit höchstens 100 Zeichen ein.",
  // Only the API names a list.
  invalid_list: "Diese Liste gibt es nicht mehr.",
} as const;

/** A new project in the own area, which arises with it when there is none. */
export async function createOwnProjectAction(
  workspaceId: string,
  name: string,
): Promise<{ id: string } | { error: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const result = await createOwnProject(
    actor,
    String(workspaceId),
    String(name),
  );
  if (result.status !== "created") {
    return { error: CREATE_REFUSALS[result.status] };
  }
  // The frame has to know that the address of the project belongs to the personal area.
  refresh();
  return { id: result.project.id };
}

const BASE_REFUSALS = {
  ...CREATE_REFUSALS,
  forbidden: "Du darfst hier keine eigene Base anlegen.",
  invalid_description: "Die Beschreibung ist zu lang.",
} as const;

/** The same for a base. */
export async function createOwnBaseAction(
  workspaceId: string,
  name: string,
): Promise<{ id: string } | { error: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const result = await createOwnBase(actor, String(workspaceId), {
    name: String(name),
  });
  if (result.status !== "created") {
    return { error: BASE_REFUSALS[result.status] };
  }
  refresh();
  return { id: result.base.id };
}
