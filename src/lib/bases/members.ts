import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate,
  listPlaceMembers,
  listPlaceMembersPage,
  removePlaceMember,
} from "@/lib/places";

/** Membership of a base: that of the place (src/lib/places), for bases alone. */

export const listBaseMembers = listPlaceMembers.bind(null, "base");
export const listBaseMembersPage = listPlaceMembersPage.bind(null, "base");
export const findBaseCandidate = findAddCandidate.bind(null, "base");
export const addBaseMember = addPlaceMember.bind(null, "base");
export const changeBaseMemberRole = changePlaceMemberRole.bind(null, "base");
export const removeBaseMember = removePlaceMember.bind(null, "base");
