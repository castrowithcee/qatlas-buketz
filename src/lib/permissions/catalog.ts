/**
 * The fixed catalog of permissions. Roles live in the database and bundle catalog keys
 * (table role_permission); every check asks for one of these keys, never for a role.
 * A new permission is added here and assigned to roles by a migration.
 */
export const PERMISSIONS = [
  "members.manage",
  "workspace_catalog.manage",
  "projects.create",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: unknown): value is Permission {
  return (
    typeof value === "string" &&
    (PERMISSIONS as readonly string[]).includes(value)
  );
}
