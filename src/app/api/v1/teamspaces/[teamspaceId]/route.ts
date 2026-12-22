import {
  teamspaceChangeSchema,
  teamspaceParamsSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  throwTeamspaceRefusal,
  toAnswer,
} from "@/app/api/v1/teamspaces/answer";
import { changeTeamspace, getTeamspace } from "@/lib/teamspaces";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { teamspaceId } = parseInput(
    teamspaceParamsSchema,
    params,
    "parameter",
  );
  const teamspace = await getTeamspace(auth.actor, teamspaceId);
  if (!teamspace) throw errors.notFound();
  return Response.json(toAnswer(teamspace));
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { teamspaceId } = parseInput(
      teamspaceParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      teamspaceChangeSchema,
      request,
    );
    const result = await changeTeamspace(auth.actor, teamspaceId, {
      ...change,
      version: requestedVersion(request, version),
    });
    if (result.status !== "changed") {
      return throwTeamspaceRefusal(
        result,
        "The account may not manage this teamspace.",
      );
    }
    return Response.json(toAnswer(result.teamspace));
  },
);
