import type { ReactNode } from "react";
import type { PlaceMember } from "@/lib/places";

/** The members of a place. Without `controls` the role is only shown. */
export function PlaceMemberList({
  members,
  selfId,
  controls,
}: {
  members: PlaceMember[];
  selfId: string;
  controls?: (member: PlaceMember) => ReactNode;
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
          {controls ? (
            controls(member)
          ) : (
            <span className="text-muted">{member.roleName}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
