import {
  addPlaceMember,
  changePlaceMemberRole,
  listPlaceMembersPage,
  removePlaceMember,
} from "@/lib/places";

/** Project membership: that of the place (src/lib/places), for projects alone. */

export const listProjectMembersPage = listPlaceMembersPage.bind(
  null,
  "project",
);
export const addProjectMember = addPlaceMember.bind(null, "project");
export const changeProjectMemberRole = changePlaceMemberRole.bind(
  null,
  "project",
);
export const removeProjectMember = removePlaceMember.bind(null, "project");
