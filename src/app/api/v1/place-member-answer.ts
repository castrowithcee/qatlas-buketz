import { errors } from "@/lib/api/errors";
import type { changePlaceMemberRole, addPlaceMember } from "@/lib/places";

type MemberStatus = Awaited<
  ReturnType<typeof addPlaceMember | typeof changePlaceMemberRole>
>["status"];

/** 204 for a change of the members of a teamspace, a base or a personal area, or the refusal. */
export async function placeMemberAnswer(
  kind: "teamspace" | "base" | "personal area",
  seen: () => Promise<unknown>,
  status: MemberStatus,
): Promise<Response> {
  switch (status) {
    case "added":
    case "changed":
    case "removed":
      return new Response(null, { status: 204 });
    case "forbidden":
      // The operation does not tell whether the place exists for the account.
      throw (await seen())
        ? errors.forbidden(`The account may not manage this ${kind}.`)
        : errors.notFound();
    case "invalid_role":
      throw errors.invalidRequest(
        `There is no such role for a member of a ${kind}.`,
        "roleId",
      );
    case "not_workspace_member":
      throw errors.invalidRequest(
        "The account is no member of the workspace.",
        "accountId",
      );
    case "already_member":
      throw errors.conflict(
        "The account is a member already.",
        "accountId",
        "Change its role instead.",
      );
    case "unknown_member":
      throw errors.notFound();
    case "last_manager":
      throw errors.conflict(
        `This is the last member who may manage the ${kind}.`,
        "accountId",
        "Let another member manage it first.",
      );
  }
}
