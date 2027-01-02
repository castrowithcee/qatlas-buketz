"use server";

import { currentActor } from "@/app/(app)/own-workspaces";
import { listFilePlaces } from "@/lib/files";

/** The places of a workspace that take something new from the account, for "+" of the sidebar. */
export async function openPlacesAction(workspaceId: string) {
  const actor = await currentActor();
  if (!actor) return [];
  return (await listFilePlaces(actor, workspaceId))
    .filter(({ isOpen }) => isOpen)
    .map(({ id, kind, name }) => ({ id, kind, name }));
}
