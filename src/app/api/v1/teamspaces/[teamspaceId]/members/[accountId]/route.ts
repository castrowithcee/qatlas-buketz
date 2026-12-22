import {
  teamspaceMemberChangeSchema,
  teamspaceMemberParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { memberAnswer } from "@/app/api/v1/teamspaces/answer";
import {
  changeTeamspaceMemberRole,
  removeTeamspaceMember,
} from "@/lib/teamspaces";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { teamspaceId, accountId } = parseInput(
      teamspaceMemberParamsSchema,
      params,
      "parameter",
    );
    const { roleId } = await parseBody(teamspaceMemberChangeSchema, request);
    const { status } = await changeTeamspaceMemberRole(
      auth.actor,
      teamspaceId,
      accountId,
      roleId,
    );
    return memberAnswer(auth.actor, teamspaceId, status);
  },
);

export const DELETE = apiRoute(
  { access: "session" },
  async ({ auth, params }) => {
    const { teamspaceId, accountId } = parseInput(
      teamspaceMemberParamsSchema,
      params,
      "parameter",
    );
    const { status } = await removeTeamspaceMember(
      auth.actor,
      teamspaceId,
      accountId,
    );
    return memberAnswer(auth.actor, teamspaceId, status);
  },
);
