import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate,
  listPlaceMembers,
  listPlaceMembersPage,
  removePlaceMember,
} from "@/lib/places";

/**
 * Who sees a personal area: its owner and whom the owner has invited. Members of the workspace,
 * guests too, each with a role that does not manage. No groups.
 */

export const listPersonalMembers = listPlaceMembers.bind(null, "personal");
export const listPersonalMembersPage = listPlaceMembersPage.bind(
  null,
  "personal",
);
export const findPersonalCandidate = findAddCandidate.bind(null, "personal");
export const addPersonalMember = addPlaceMember.bind(null, "personal");
export const changePersonalMemberRole = changePlaceMemberRole.bind(
  null,
  "personal",
);
export const removePersonalMember = removePlaceMember.bind(null, "personal");
