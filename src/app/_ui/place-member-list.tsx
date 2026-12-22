import type { ReactNode } from "react";
import type { PlaceMember } from "@/lib/places";

/**
 * The members of a place. `controls` change the membership of its own, so without them, or for one
 * who is here only through a group, the role is only shown.
 */
export function PlaceMemberList({
  members,
  selfId,
  controls,
}: {
  members: PlaceMember[];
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
          {controls && member.ownRoleId !== null ? (
            controls(member, member.ownRoleId)
          ) : (
            <span className="text-muted">{member.roleName}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
