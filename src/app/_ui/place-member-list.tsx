import type { ReactNode } from "react";
import type { PlaceMember, PlaceRole } from "@/lib/places";

/**
 * The members of a place. `controls` change the membership of its own, so without them, or for one
 * who is here only through a group, the role is only shown. `roles` name the role of its own next
 * to those of the groups.
 */
export function PlaceMemberList({
  members,
  roles,
  selfId,
  controls,
}: {
  members: PlaceMember[];
  roles: PlaceRole[];
  selfId: string;
  controls?: (member: PlaceMember, ownRoleId: string) => ReactNode;
}) {
  return (
    <ul className="divide-line border-line rounded-box divide-y border">
      {members.map((member) => (
        <li key={member.userId} className="flex flex-col gap-2 p-3 text-sm">
          <span className="wrap-anywhere">
            {member.name}
            {member.email ? ` <${member.email}>` : ""}
            {member.userId === selfId ? " (du)" : ""}
            {member.external ? " (extern, Gast)" : ""}
          </span>
          {member.groups.length > 0 && (
            <ul
              aria-label={`Herkunft des Zugriffs von ${member.name}`}
              className="text-muted flex flex-col gap-1"
            >
              <li className="text-fg font-semibold">
                Insgesamt gilt: {member.roleName}
              </li>
              {member.ownRoleId !== null && (
                <li>
                  Einzeln:{" "}
                  {roles.find(({ id }) => id === member.ownRoleId)?.name}
                </li>
              )}
              {member.groups.map((group) => (
                <li key={group.id} className="wrap-anywhere">
                  Über Gruppe „{group.name}“: {group.roleName}
                  {group.leads && (
                    <span className="text-fg block">
                      Leitet die verantwortliche Gruppe und verwaltet deshalb
                      mit
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {controls && member.ownRoleId !== null ? (
            controls(member, member.ownRoleId)
          ) : member.groups.length === 0 ? (
            <span className="text-muted">{member.roleName}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
