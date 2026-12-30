"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import {
  beginWorkspace,
  getWorkspaceBegin,
  WORKSPACE_SETS,
  type WorkspaceSet,
} from "@/lib/workspaces";
import { SIGNED_OUT } from "./[projectId]/aufgaben/task-request";

/** Says why nothing was chosen. Null when the page now shows what became of it, also of the choice of another owner. */
export async function beginWorkspaceAction(
  workspaceId: string,
  set: WorkspaceSet | null,
): Promise<string | null> {
  const actor = await getSessionActor(await headers());
  if (!actor) return SIGNED_OUT;
  const chosen = WORKSPACE_SETS.find((it) => it === set) ?? null;
  const { status } = await beginWorkspace(actor, workspaceId, chosen);
  if (status === "forbidden") return "Das kann nur ein Owner auswählen.";
  refresh();
  return null;
}

/** Whether the worker is done. The page then shows what there is. */
export async function isBeginOverAction(workspaceId: string): Promise<boolean> {
  const actor = await getSessionActor(await headers());
  const begin = actor && (await getWorkspaceBegin(actor, workspaceId));
  if (begin?.status === "pending") return false;
  refresh();
  return true;
}
