import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate,
  listPlaceMembers,
  listPlaceMembersPage,
  removePlaceMember,
} from "@/lib/places";

/** Membership of a teamspace: that of the place (src/lib/places), for teamspaces alone. */

export const listTeamspaceMembers = listPlaceMembers.bind(null, "teamspace");
export const listTeamspaceMembersPage = listPlaceMembersPage.bind(
  null,
  "teamspace",
);
export const findTeamspaceCandidate = findAddCandidate.bind(null, "teamspace");
export const addTeamspaceMember = addPlaceMember.bind(null, "teamspace");
export const changeTeamspaceMemberRole = changePlaceMemberRole.bind(
  null,
  "teamspace",
);
export const removeTeamspaceMember = removePlaceMember.bind(null, "teamspace");
