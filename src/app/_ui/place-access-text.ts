import type { PlaceGroup } from "@/lib/groups";
import type { PlaceKind, TeamPlaceKind } from "@/lib/permissions";
import type { PlaceMember, PlaceRole } from "@/lib/places";

/** A person or group with access to a place, as its row shows it. */
export type AccessEntry = {
  kind: "user" | "group";
  id: string;
  name: string;
  /** Lines below the name. */
  details: string[];
  /** The role of its own, null for one who is here only through groups. */
  roleId: string | null;
  /** The role to show where it cannot be changed. */
  roleName: string;
  /** The roles to choose from. */
  roles: PlaceRole[];
  /** What removing takes with it. */
  removing: string;
  /** What a weaker role takes with it. */
  lowering: string;
  /** Of the role of a group. */
  version?: number;
  /** No person, but an agent of the workspace. */
  agent?: boolean;
};

const HERE = {
  project: "dieses Projekt",
  teamspace: "diesen Teamspace",
  base: "diese Base",
  personal: "diesen Bereich",
} as const;
const TASKS =
  " Kann jemand nicht mehr bearbeiten, endet auch die Zuständigkeit für Aufgaben.";
const people = (count: number) =>
  count === 1 ? "1 Person" : `${count} Personen`;

export function groupEntry(
  place: TeamPlaceKind,
  group: PlaceGroup,
  roles: PlaceRole[],
): AccessEntry {
  const tasks = place === "project" ? TASKS : "";
  return {
    kind: "group",
    id: group.id,
    name: group.name,
    details: [
      people(group.memberCount),
      ...(group.responsible
        ? ["Verantwortlich: Die Leitung dieser Gruppe verwaltet mit"]
        : []),
    ],
    roleId: group.roleId,
    roleName: group.roleName,
    // The actor may not give every role that the group already has.
    roles: roles.some(({ id }) => id === group.roleId)
      ? roles
      : [...roles, { id: group.roleId, name: group.roleName }],
    removing: `Die Gruppe „${group.name}“ (${people(group.memberCount)}) verliert den Zugriff auf ${HERE[place]}. Zugriff behält nur, wer auch einzeln oder über eine andere Gruppe hier ist.${group.responsible ? " Die Gruppe ist dann auch nicht mehr verantwortlich, und ihre Leitung verwaltet nicht mehr mit." : ""}${tasks}`,
    lowering: `Das gilt für ${group.memberCount === 1 ? "ihr Mitglied" : `alle ${group.memberCount} Mitglieder`}, die hier keine stärkere Rolle haben.${tasks}`,
    version: group.version,
  };
}

export function memberEntry(
  place: PlaceKind,
  member: PlaceMember,
  roles: PlaceRole[],
  selfId: string,
): AccessEntry {
  const { name, groups, ownRoleId } = member;
  const tasks = place === "project" ? TASKS : "";
  const through = groups.map((group) => `„${group.name}“`).join(", ");
  // Only the owner of a personal area has a role without a membership, in it and in its projects.
  const isOwner = ownRoleId === null && groups.length === 0;
  const released =
    place === "project" ? " Aus dessen Aufgaben wird er ausgetragen." : "";
  return {
    kind: "user",
    id: member.userId,
    name,
    ...(member.agent && { agent: true }),
    details: [
      ...(member.agent ? ["Agent des Workspace"] : []),
      ...(member.userId === selfId ? ["Das bist du"] : []),
      ...(member.email ? [member.email] : []),
      ...(member.external ? ["Gast, extern"] : []),
      ...groups.map(
        (group) => `Über Gruppe „${group.name}“: ${group.roleName}`,
      ),
      ...(groups.some(({ leads }) => leads)
        ? ["Leitet die verantwortliche Gruppe und verwaltet deshalb mit"]
        : []),
      ...(groups.length > 0 && ownRoleId !== null
        ? [`Insgesamt gilt: ${member.roleName}`]
        : []),
    ],
    roleId: ownRoleId,
    roleName: isOwner ? "Eigentümer" : member.roleName,
    roles,
    removing: member.agent
      ? `${name} verliert den Zugriff auf ${HERE[place]}.${released}`
      : through
        ? `${name} verliert die eigene Rolle. Über ${through} bleibt der Zugriff auf ${HERE[place]} bestehen.${tasks}`
        : `${name} verliert den Zugriff auf ${HERE[place]}.${place === "project" ? " Auch die Zuständigkeit für Aufgaben endet." : ""}`,
    lowering: member.agent
      ? `${name} darf hier dann weniger.${released}`
      : `${name} darf hier dann weniger${through ? `, soweit nicht ${through} mehr erlaubt` : ""}.${tasks}`,
  };
}

/** What the responsible group means, with the names of those who lead it. */
export function responsibleText(
  group: { name: string } | null,
  leads: string[],
): string {
  if (!group) {
    return "Ohne Gruppe verwalten hier nur Personen und Gruppen mit der Rolle Verwalter.";
  }
  return leads.length === 0
    ? "Die Leitung der Gruppe darf hier alles verwalten. Noch leitet sie niemand."
    : `Die Leitung der Gruppe, ${leads.join(", ")}, darf hier alles verwalten.`;
}
