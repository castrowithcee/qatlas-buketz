import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getPersonal } from "@/lib/personal";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readPersonal = cache(getPersonal);

/**
 * 404 without an invitation, for a made-up id and when the area belongs to another workspace than
 * the address says: all of them alike.
 */
export async function requirePersonal(workspaceId: string, personalId: string) {
  const session = await requireSession();
  const actor = await sessionActor();
  const personal = actor && (await readPersonal(actor, personalId));
  if (!actor || !personal || personal.workspaceId !== workspaceId) notFound();
  return { session, actor, personal };
}
