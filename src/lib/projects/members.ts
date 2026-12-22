import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate as findPlaceCandidate,
  listPlaceMembers,
  removePlaceMember,
  type PlaceRole,
} from "@/lib/places";

/** Project membership: that of the place (src/lib/places), for projects alone. */

export type { AddCandidate } from "@/lib/places";
export type ProjectRole = PlaceRole;

export const listProjectMembers = listPlaceMembers.bind(null, "project");
export const findAddCandidate = findPlaceCandidate.bind(null, "project");
export const addProjectMember = addPlaceMember.bind(null, "project");
export const changeProjectMemberRole = changePlaceMemberRole.bind(
  null,
  "project",
);
export const removeProjectMember = removePlaceMember.bind(null, "project");
