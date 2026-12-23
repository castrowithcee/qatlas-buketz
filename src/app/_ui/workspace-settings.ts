import {
  workspaceCatalogsPath,
  workspaceFieldsPath,
  workspaceGroupsPath,
  workspaceMembersPath,
  workspaceSettingsPath,
} from "@/lib/auth/routes";
import type { NavWorkspace } from "./nav-entries";

/** The settings pages of a workspace that the account may open. */
export function workspaceSettings({
  id,
  canManageMembers,
  canManageSettings,
}: NavWorkspace): { title: string; href: string }[] {
  return [
    ...(canManageSettings
      ? [{ title: "Allgemein", href: workspaceSettingsPath(id) }]
      : []),
    ...(canManageMembers
      ? [{ title: "Mitglieder", href: workspaceMembersPath(id) }]
      : []),
    { title: "Gruppen", href: workspaceGroupsPath(id) },
    { title: "Felder", href: workspaceFieldsPath(id) },
    { title: "Kataloge", href: workspaceCatalogsPath(id) },
  ];
}
