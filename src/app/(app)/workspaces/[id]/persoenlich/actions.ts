"use server";

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { personalPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import { openPersonal } from "@/lib/personal";

/** Opens the own area of the workspace, which arises with the first call. */
export async function openPersonalAction(form: FormData): Promise<void> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const workspaceId = String(form.get("workspaceId") ?? "");
  const result = await openPersonal(actor, workspaceId);
  if (result.status !== "open") notFound();
  redirect(personalPath(workspaceId, result.personal.id));
}
