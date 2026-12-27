/**
 * The fixed catalog of permissions. Roles live in the database and bundle catalog keys
 * (table role_permission); every check asks for one of these keys, never for a role.
 * A new permission is added here and assigned to roles by a migration.
 *
 * Workspace permissions are held through a workspace membership, project permissions through a role
 * in a place, whatever its kind, own or through a group, or through places.manage. The two sets
 * never mix: a workspace role carries only the first, a role of a place only the second.
 */
export const WORKSPACE_PERMISSIONS = [
  "members.manage",
  "groups.manage",
  "roles.manage",
  "usage.view",
  // Reading the audit log, see src/lib/audit.
  "audit.view",
  "workspace_catalog.manage",
  "workspace_settings.manage",
  "projects.create",
  "teamspaces.create",
  "bases.create",
  // A personal area of the own. Without it an existing one can only be read, also by those invited.
  "personal.use",
  // Looking into the personal area of somebody else with a reason, see src/lib/inspection. Never counts
  // for an instance admin or a token.
  "personal.inspect",
  // What makes an owner: the rights of a manager in every place of the workspace.
  "places.manage",
] as const;

export const PROJECT_PERMISSIONS = [
  "project.view",
  "project.comment",
  "project.edit",
  "project.history",
  "project.manage",
] as const;

export const PERMISSIONS = [
  ...WORKSPACE_PERMISSIONS,
  ...PROJECT_PERMISSIONS,
] as const;

export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number];
export type ProjectPermission = (typeof PROJECT_PERMISSIONS)[number];
export type Permission = WorkspacePermission | ProjectPermission;

/**
 * Whether somebody loses a permission who has the one role and gets the other. Also when that is not
 * known, as for a role that the actor cannot give.
 */
export const takesPermissions = (
  before: { permissions?: string[] } | undefined,
  next: { permissions?: string[] } | undefined,
): boolean =>
  !before?.permissions ||
  !next?.permissions ||
  before.permissions.some((it) => !next.permissions!.includes(it));

export function isPermission(value: unknown): value is Permission {
  return (
    typeof value === "string" &&
    (PERMISSIONS as readonly string[]).includes(value)
  );
}

export function isWorkspacePermission(
  value: unknown,
): value is WorkspacePermission {
  return (
    typeof value === "string" &&
    (WORKSPACE_PERMISSIONS as readonly string[]).includes(value)
  );
}

export function isProjectPermission(
  value: unknown,
): value is ProjectPermission {
  return (
    typeof value === "string" &&
    (PROJECT_PERMISSIONS as readonly string[]).includes(value)
  );
}
