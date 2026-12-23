import { baseMemberParamsSchema } from "@/lib/api/endpoints/bases";
import { teamspaceMemberChangeSchema } from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { memberAnswer } from "@/app/api/v1/bases/answer";
import { changeBaseMemberRole, removeBaseMember } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, accountId } = parseInput(
      baseMemberParamsSchema,
      params,
      "parameter",
    );
    const { roleId } = await parseBody(teamspaceMemberChangeSchema, request);
    const { status } = await changeBaseMemberRole(
      auth.actor,
      baseId,
      accountId,
      roleId,
    );
    return memberAnswer(auth.actor, baseId, status);
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { baseId, accountId } = parseInput(
      baseMemberParamsSchema,
      params,
      "parameter",
    );
    const { status } = await removeBaseMember(auth.actor, baseId, accountId);
    return memberAnswer(auth.actor, baseId, status);
  },
);
