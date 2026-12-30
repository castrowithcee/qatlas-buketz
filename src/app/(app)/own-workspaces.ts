import { headers } from "next/headers";
import { cache } from "react";
import { remainingText, type DeletedPlace } from "@/app/_ui/deleted-workspaces";
import { personalOwner } from "@/app/_ui/personal-text";
import { listGrantedApps } from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";
import {
  getWorkspaceBases,
  listOwnBases,
  type WorkspaceBase,
} from "@/lib/bases";
import {
  hasWorkspacePermission,
  type WorkspacePermission,
} from "@/lib/permissions";
import { listPersonal } from "@/lib/personal";
import { getWorkspaceProjects, listOwnProjects } from "@/lib/projects";
import { listSharedWithMe, readPublicMarks } from "@/lib/shares";
import { seesTemplates } from "@/lib/templates";
import { getWorkspaceTeamspaces } from "@/lib/teamspaces";
import { listDeletedWorkspaces, listOwnWorkspaces } from "@/lib/workspaces";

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

/** The bases in personal areas, which workspaceBases leaves out. */
export const ownBases = cache(async (workspaceId: string) => {
  const actor = await currentActor();
  return actor && listOwnBases(actor, workspaceId, { counts: false });
});

const navBase = ({
  id,
  name,
  canEdit,
  version,
  canManage,
  tables,
}: Omit<WorkspaceBase, "groups">) => ({
  id,
  name,
  canEdit,
  version,
  canManage,
  tables,
});

export const deletedWorkspaces = cache(async (): Promise<DeletedPlace[]> => {
  const actor = await currentActor();
  if (!actor) return [];
  const now = Date.now();
  return (await listDeletedWorkspaces(actor)).map(
    ({ id, name, restorableUntil }) => ({
      id,
      name,
      left: remainingText(restorableUntil, now),
    }),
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
        apps,
        canManageSettings,
        canManageCatalogs,
        canManageGroups,
        canManageRoles,
        canViewUsage,
        canViewAudit,
        canRename,
        canInspect,
        usesTemplates,
        inPersonal,
        personalBases,
        publicMarks,
      ] = await Promise.all([
        workspaceProjects(workspace.id),
        workspaceTeamspaces(workspace.id),
        workspaceBases(workspace.id),
        actor && listPersonal(actor, workspace.id),
        actor &&
          listSharedWithMe(actor, workspace.id, { limit: 1, after: null }),
        actor &&
          listGrantedApps(actor, workspace.id, { limit: 1, after: null }),
        may("workspace_settings.manage"),
        may("workspace_catalog.manage"),
        may("groups.manage"),
        may("roles.manage"),
        may("usage.view"),
        may("audit.view"),
        may("places.manage"),
        may("personal.inspect"),
        actor ? seesTemplates(actor, workspace.id) : false,
        ownProjects(workspace.id),
        ownBases(workspace.id),
        actor && readPublicMarks(actor, workspace.id),
      ]);
      // Null: the membership ended between the two reads.
      if (!data) return [];
      const basesInAreas = [
        ...(personalBases?.own ?? []),
        ...(personalBases?.shared ?? []),
      ];
      const personalPlaces = [
        ...(inPersonal?.own ?? []),
        ...(inPersonal?.shared ?? []),
        ...basesInAreas,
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
          canViewAudit,
          canRename,
          canInspect,
          seesTemplates: usesTemplates,
          hasPersonal:
            (!!personal && (personal.canOpen || personal.areas.length > 0)) ||
            personalPlaces.length > 0,
          personalPlaces,
          publicMarks: publicMarks ?? { teamspaces: [], pages: [] },
          shortIdProjects: [
            ...data.projects,
            ...(inPersonal?.own ?? []),
            ...(inPersonal?.shared ?? []),
          ].map(({ code, hidesShortIds }) => ({ code, hidesShortIds })),
          ownPlaces: [
            ...(personal?.areas.filter(({ own }) => own) ?? []),
            ...(inPersonal?.own ?? []),
            ...(personalBases?.own ?? []),
          ].map(({ id }) => id),
          hasShared: !!shared?.items.length || !!apps?.items.length,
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
          bases: [
            ...(bases?.bases ?? []).map(navBase),
            ...basesInAreas
              .filter(({ archived }) => !archived)
              .map((base) => ({
                ...navBase(base),
                personal: personalOwner(base, actor),
              })),
          ],
        },
      ];
    }),
  );
  return all.flat();
});
