import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getTeamspace } from "@/lib/teamspaces";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const sessionActor = cache(async () => getSessionActor(await headers()));
const readTeamspace = cache(getTeamspace);

/** 404 without access, and when the teamspace belongs to another workspace than the address says. */
export async function requireTeamspace(
  workspaceId: string,
  teamspaceId: string,
) {
  const session = await requireSession();
  const actor = await sessionActor();
  const teamspace = actor && (await readTeamspace(actor, teamspaceId));
  if (!actor || !teamspace || teamspace.workspaceId !== workspaceId) notFound();
  return { session, actor, teamspace };
}
