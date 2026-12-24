import {
  addPlaceMember,
  changePlaceMemberRole,
  listPlaceMembers,
  removePlaceMember,
} from "@/lib/places";

/** Project membership: that of the place (src/lib/places), for projects alone. */

export const listProjectMembers = listPlaceMembers.bind(null, "project");
export const addProjectMember = addPlaceMember.bind(null, "project");
export const changeProjectMemberRole = changePlaceMemberRole.bind(
  null,
  "project",
);
export const removeProjectMember = removePlaceMember.bind(null, "project");
