import type { Permission } from "@/lib/permissions/catalog";
import type { Role, RoleLevel, RoleUsage } from "@/lib/roles";

/** The permissions to choose from, in the order they are shown. places.manage is never one. */
export const CHOICES: Record<RoleLevel, [Permission, string][]> = {
  workspace: [
    ["members.manage", "Mitglieder einladen und entfernen"],
    ["groups.manage", "Gruppen verwalten"],
    ["roles.manage", "Rollen verwalten"],
    ["workspace_catalog.manage", "Felder und Kataloge verwalten"],
    ["workspace_settings.manage", "Einstellungen ändern"],
    ["usage.view", "Nutzung und Speicher sehen"],
    ["audit.view", "Protokoll lesen"],
    ["projects.create", "Projekte anlegen"],
    ["teamspaces.create", "Teamspaces anlegen"],
    ["bases.create", "Bases anlegen"],
    ["personal.use", "Persönlichen Bereich nutzen"],
    ["personal.inspect", "Persönliche Bereiche einsehen"],
  ],
  place: [
    ["project.view", "Ansehen"],
    ["project.comment", "Kommentieren"],
    ["project.edit", "Bearbeiten"],
    ["project.history", "Verlauf und frühere Fassungen ansehen"],
    ["project.manage", "Verwalten"],
  ],
};

/** What a permission of a place takes with it. The database refuses every other bundle. */
const INCLUDES: Partial<Record<Permission, Permission[]>> = {
  "project.edit": ["project.comment"],
  "project.manage": ["project.comment", "project.edit", "project.history"],
};

/** Ticks or unticks a permission, with what it includes or what includes it. */
export function toggled(
  permissions: Permission[],
  permission: Permission,
  on: boolean,
): Permission[] {
  if (on) {
    const added = [permission, ...(INCLUDES[permission] ?? [])];
    return [...new Set([...permissions, ...added])];
  }
  return permissions.filter(
    (it) => it !== permission && !INCLUDES[it]?.includes(permission),
  );
}

export const permissionLabels = (level: RoleLevel, list: Permission[]) =>
  CHOICES[level]
    .filter(([permission]) => list.includes(permission))
    .map(([, label]) => label);

/** The predefined roles by name, in the order they are listed. */
const PREDEFINED: Record<string, string> = {
  Owner: "Alles, sieht alle Orte",
  Admin: "Verwaltet, sieht keine fremden Inhalte",
  Mitglied: "Legt an und arbeitet mit",
  Gast: "Nur eingeladene Orte",
  Verwalter: "Verwaltet den Ort und wer Zugriff hat",
  Bearbeiter: "Liest und bearbeitet",
  Kommentator: "Liest und kommentiert",
  Leser: "Liest",
};

export const description = (role: Role) =>
  role.predefined ? (PREDEFINED[role.name] ?? "") : "Eigene Rolle";

/** Predefined ones first, own ones stay sorted by name. */
export function ordered(roles: Role[]): Role[] {
  const names = Object.keys(PREDEFINED);
  const rank = (role: Role) =>
    role.predefined ? names.indexOf(role.name) : names.length;
  return [...roles].sort((a, b) => rank(a) - rank(b));
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export const isUsed = (usage: RoleUsage | null) =>
  !!usage && usage.members + usage.groups + usage.invitations > 0;

/** Who has a role. People with a role of a place count once per place. */
export function usageText(level: RoleLevel, usage: RoleUsage): string {
  const parts =
    level === "workspace"
      ? [count(usage.members, "Person", "Personen")]
      : [`${usage.members}-mal an Personen`, `${usage.groups}-mal an Gruppen`];
  if (usage.invitations > 0) {
    parts.push(
      count(usage.invitations, "offene Einladung", "offene Einladungen"),
    );
  }
  return parts.join(", ");
}
