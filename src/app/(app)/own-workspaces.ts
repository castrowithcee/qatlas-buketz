import { headers } from "next/headers";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import {
  hasWorkspacePermission,
  type WorkspacePermission,
} from "@/lib/permissions";
import { getWorkspaceProjects } from "@/lib/projects";
import { getWorkspaceTeamspaces } from "@/lib/teamspaces";
import { listOwnWorkspaces } from "@/lib/workspaces";

// Shared by the layout and the page of one request, so that nothing is read twice.

export const currentActor = cache(async () => getSessionActor(await headers()));

export const workspaceProjects = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return actor && getWorkspaceProjects(actor, workspaceId);
});

export const workspaceTeamspaces = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return (
    actor && getWorkspaceTeamspaces(actor, workspaceId, { archived: false })
  );
});

export const ownWorkspaces = cache(async () => {
  const workspaces = await listOwnWorkspaces(await headers());
  const actor = await currentActor();
  const all = await Promise.all(
    workspaces.map(async (workspace) => {
      const may = (permission: WorkspacePermission) =>
        actor ? hasWorkspacePermission(actor, workspace.id, permission) : false;
      const [data, knowledge, canManageSettings, canManageCatalogs] =
        await Promise.all([
          workspaceProjects(workspace.id),
          workspaceTeamspaces(workspace.id),
          may("workspace_settings.manage"),
          may("workspace_catalog.manage"),
        ]);
      // Null: the membership ended between the two reads.
      if (!data) return [];
      return [
        {
          ...workspace,
          canCreate: data.canCreate,
          canCreateTeamspace: knowledge?.canCreate ?? false,
          canManageSettings,
          canManageCatalogs,
          // Only what the browser needs; the frame hands this to a client component.
          projects: data.projects.map(
            ({ id, name, archived, version, canEdit, canManage }) => ({
              id,
              name,
              archived,
              version,
              canEdit,
              canManage,
            }),
          ),
          teamspaces: (knowledge?.teamspaces ?? []).map(
            ({ id, name, canEdit, version, canManage }) => ({
              id,
              name,
              canEdit,
              version,
              canManage,
            }),
          ),
        },
      ];
    }),
  );
  return all.flat();
});
