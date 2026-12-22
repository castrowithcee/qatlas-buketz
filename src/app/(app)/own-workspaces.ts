import { headers } from "next/headers";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import { getWorkspaceProjects } from "@/lib/projects";
import { listOwnWorkspaces } from "@/lib/workspaces";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
export const workspaceProjects = cache(async (workspaceId: string) => {
  const actor = await getSessionActor(await headers());
  return actor && getWorkspaceProjects(actor, workspaceId);
});

export const ownWorkspaces = cache(async () => {
  const workspaces = await listOwnWorkspaces(await headers());
  const all = await Promise.all(
    workspaces.map(async (workspace) => {
      const data = await workspaceProjects(workspace.id);
      // Null: the membership ended between the two reads.
      if (!data) return [];
      return [
        {
          ...workspace,
          canCreate: data.canCreate,
          // Only what the browser needs; the frame hands this to a client component.
          projects: data.projects.map(({ id, name, archived }) => ({
            id,
            name,
            archived,
          })),
        },
      ];
    }),
  );
  return all.flat();
});
