import { headers } from "next/headers";
import { cache } from "react";
import { getSessionActor } from "@/lib/auth/access";
import { getWorkspaceBases } from "@/lib/bases";
import {
  hasWorkspacePermission,
  type WorkspacePermission,
} from "@/lib/permissions";
import { listPersonal } from "@/lib/personal";
import { getWorkspaceProjects, listOwnProjects } from "@/lib/projects";
import { listSharedWithMe, readPublicMarks } from "@/lib/shares";
import { getWorkspaceTeamspaces } from "@/lib/teamspaces";
import { listOwnWorkspaces } from "@/lib/workspaces";

// Shared by the layout and the page of one request, so that nothing is read twice.

export const currentActor = cache(async () => getSessionActor(await headers()));

const listedWorkspaces = cache(async () => listOwnWorkspaces(await headers()));

/** Its name and whether the account manages its members. Null without a membership. */
export const ownWorkspace = async (workspaceId: string) =>
  (await listedWorkspaces()).find(({ id }) => id === workspaceId) ?? null;

export const workspaceProjects = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return actor && getWorkspaceProjects(actor, workspaceId);
});

/** The projects in personal areas, which workspaceProjects leaves out. */
export const ownProjects = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return actor && listOwnProjects(actor, workspaceId);
});

export const workspaceTeamspaces = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return (
    actor && getWorkspaceTeamspaces(actor, workspaceId, { archived: false })
  );
});

export const workspaceBases = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return (
    actor &&
    getWorkspaceBases(actor, workspaceId, { archived: false, counts: false })
  );
});

export const ownWorkspaces = cache(async () => {
  const workspaces = await listedWorkspaces();
  const actor = await currentActor();
  const all = await Promise.all(
    workspaces.map(async (workspace) => {
      const may = (permission: WorkspacePermission) =>
        actor ? hasWorkspacePermission(actor, workspace.id, permission) : false;
      const [
        data,
        knowledge,
        bases,
        personal,
        shared,
        canManageSettings,
        canManageCatalogs,
        canManageGroups,
        canManageRoles,
        canViewUsage,
        canRename,
        canInspect,
        inPersonal,
        publicMarks,
      ] = await Promise.all([
        workspaceProjects(workspace.id),
        workspaceTeamspaces(workspace.id),
        workspaceBases(workspace.id),
        actor && listPersonal(actor, workspace.id),
        actor &&
          listSharedWithMe(actor, workspace.id, { limit: 1, after: null }),
        may("workspace_settings.manage"),
        may("workspace_catalog.manage"),
        may("groups.manage"),
        may("roles.manage"),
        may("usage.view"),
        may("places.manage"),
        may("personal.inspect"),
        ownProjects(workspace.id),
        actor && readPublicMarks(actor, workspace.id),
      ]);
      // Null: the membership ended between the two reads.
      if (!data) return [];
      const personalProjects = [
        ...(inPersonal?.own ?? []),
        ...(inPersonal?.shared ?? []),
      ].map(({ id }) => id);
      return [
        {
          ...workspace,
          canCreate: data.canCreate,
          canCreateTeamspace: knowledge?.canCreate ?? false,
          canCreateBase: bases?.canCreate ?? false,
          canManageSettings,
          canManageCatalogs,
          canManageGroups,
          canManageRoles,
          canViewUsage,
          canRename,
          canInspect,
          hasPersonal:
            (!!personal && (personal.canOpen || personal.areas.length > 0)) ||
            personalProjects.length > 0,
          personalProjects,
          publicMarks: publicMarks ?? { teamspaces: [], pages: [] },
          ownPlaces: [
            ...(personal?.areas.filter(({ own }) => own) ?? []),
            ...(inPersonal?.own ?? []),
          ].map(({ id }) => id),
          hasShared: !!shared && shared.items.length > 0,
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
          bases: (bases?.bases ?? []).map(
            ({ id, name, canEdit, version, canManage, tables }) => ({
              id,
              name,
              canEdit,
              version,
              canManage,
              tables,
            }),
          ),
        },
      ];
    }),
  );
  return all.flat();
});
