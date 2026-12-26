import {
  projectCountQuerySchema,
  projectGrouping,
  workspaceParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { countProjectGroups } from "@/lib/projects";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { groupBy, responsibleGroupId, personalAreaId, ...filter } =
      parseQuery(projectCountQuerySchema, new URL(request.url));
    const result = await countProjectGroups(auth.actor, workspaceId, {
      filter: {
        ...filter,
        responsibleGroup: responsibleGroupId,
        personalAreaId: personalAreaId ?? "any",
      },
      groupBy: projectGrouping(groupBy),
    });
    switch (result.status) {
      case "not_found":
        throw errors.notFound();
      case "invalid":
        throw errors.invalidRequest(result.message, result.field);
    }
    return Response.json({ data: result.groups });
  },
);
