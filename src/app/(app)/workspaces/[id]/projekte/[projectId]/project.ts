import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getProject } from "@/lib/projects";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
export const sessionActor = cache(async () => getSessionActor(await headers()));
export const readProject = cache(getProject);

/** 404 without access, and when the project belongs to another workspace than the address says. */
export async function requireProject(workspaceId: string, projectId: string) {
  const session = await requireSession();
  const actor = await sessionActor();
  const project = actor && (await readProject(actor, projectId));
  if (!actor || !project || project.workspaceId !== workspaceId) notFound();
  return { session, actor, project };
}
