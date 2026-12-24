import type { Actor } from "@/lib/auth/actor";
import { getPersonal, type Personal } from "@/lib/personal";
import { placeMemberAnswer } from "@/app/api/v1/place-member-answer";

export function toAnswer({
  id,
  name,
  own,
  owner,
  roleName,
  canEdit,
}: Personal) {
  return { id, name, own, owner, role: roleName, canEdit };
}

export const memberAnswer = (
  actor: Actor,
  personalId: string,
  status: Parameters<typeof placeMemberAnswer>[2],
) =>
  placeMemberAnswer(
    "personal area",
    () => getPersonal(actor, personalId),
    status,
  );
