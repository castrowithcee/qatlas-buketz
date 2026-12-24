import { personalMemberParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { teamspaceMemberChangeSchema } from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { memberAnswer } from "@/app/api/v1/personal-areas/answer";
import { changePersonalMemberRole, removePersonalMember } from "@/lib/personal";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { personalId, accountId } = parseInput(
      personalMemberParamsSchema,
      params,
      "parameter",
    );
    const { roleId } = await parseBody(teamspaceMemberChangeSchema, request);
    const { status } = await changePersonalMemberRole(
      auth.actor,
      personalId,
      accountId,
      roleId,
    );
    return memberAnswer(auth.actor, personalId, status);
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { personalId, accountId } = parseInput(
      personalMemberParamsSchema,
      params,
      "parameter",
    );
    const { status } = await removePersonalMember(
      auth.actor,
      personalId,
      accountId,
    );
    return memberAnswer(auth.actor, personalId, status);
  },
);
